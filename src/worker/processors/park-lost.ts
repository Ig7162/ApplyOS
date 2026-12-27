/** A run lost with no worker to drive it, ended as PREPARED with everything its checkpoint holds. */
import { eq } from "drizzle-orm";
import { transitionApplication, type Db } from "@/db/application-transitions";
import { announcePrepared } from "@/db/prepared";
import { keepAsPrepared } from "@/db/returns";
import { applications } from "@/db/schema";
import { PREPARED_MESSAGE } from "@/domain/application-transition";

export async function parkLost(
  db: Db,
  applicationId: string,
  from: "RUNNING" | "AWAITING_HUMAN",
  attempt: number,
  publish: (app: { id: string; status: string; attemptCount: number }) => void,
): Promise<void> {
  const [app] = await db.select({ userId: applications.userId }).from(applications).where(eq(applications.id, applicationId));
  if (!app) return;
  await keepAsPrepared(db, app.userId, applicationId);
  await transitionApplication(db, {
    id: applicationId, from, to: "FAILED", actor: "SYSTEM", expectedAttempt: attempt, onCommitted: publish,
    failureCode: "PREPARED", failureReason: PREPARED_MESSAGE,
  });
  await announcePrepared(db, app.userId).catch(() => 0);
}
