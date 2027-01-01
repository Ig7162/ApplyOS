/** Retention of field pictures: gone once the application is submitted, discarded or deleted, and after 14 days. */
import { and, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, preparedApplications } from "@/db/schema";
import { CROP_RETENTION_DAYS } from "@/domain/question-crops";

export interface CropStore {
  listCrops(): Promise<{ key: string; modifiedAt: Date }[]>;
  delete(key: string): Promise<void>;
}

export async function sweepQuestionCrops(db: Db, store: CropStore, now = new Date()): Promise<number> {
  const crops = (await store.listCrops()).map((c) => {
    const [, userId = "", applicationId = ""] = c.key.split("/");
    return { ...c, userId, applicationId };
  });
  if (crops.length === 0) return 0;
  const ids = [...new Set(crops.map((c) => c.applicationId))];
  const rows = await db
    .select({ id: applications.id, userId: applications.userId, status: applications.status, failureCode: applications.failureCode })
    .from(applications)
    .where(inArray(applications.id, ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  // A discard that can still be undone keeps its pictures; purgeDiscarded ends that.
  const undoable = new Set(
    (await db.select({ id: preparedApplications.applicationId }).from(preparedApplications)
      .where(and(inArray(preparedApplications.applicationId, ids), isNotNull(preparedApplications.discardedAt)))).map((r) => r.id),
  );
  const cutoff = now.getTime() - CROP_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const c of crops) {
    const app = byId.get(c.applicationId);
    const over = !app || app.userId !== c.userId || app.status === "SUBMITTED" || (app.status === "FAILED" && app.failureCode === "CANCELLED" && !undoable.has(c.applicationId));
    if (!over && c.modifiedAt.getTime() >= cutoff) continue;
    await store.delete(c.key);
    removed += 1;
  }
  return removed;
}
