import { and, eq, lt } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications } from "@/db/schema";

/** This user's applications that have been RUNNING, unchanged, since before `before`. Heartbeats are checked by the caller. */
export async function listLongRunningIds(db: Db, userId: string, before: Date): Promise<string[]> {
  const rows = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.status, "RUNNING"), lt(applications.updatedAt, before)));
  return rows.map((r) => r.id);
}
