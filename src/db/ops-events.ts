import { desc, lt } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { opsEvents } from "@/db/schema";

export const OPS_EVENTS_RETENTION_DAYS = 30;

export interface NewOpsEvent {
  check: string;
  action: string;
  result: string;
}

export async function recordOpsEvent(db: Db, event: NewOpsEvent): Promise<void> {
  await db.insert(opsEvents).values({
    checkName: event.check.slice(0, 80),
    action: event.action.slice(0, 80),
    result: event.result.slice(0, 300),
  });
}

/** System-wide (no user data); callers gate who may read it. */
export async function listRecentOpsEvents(db: Db, limit = 20) {
  return db.select().from(opsEvents).orderBy(desc(opsEvents.time)).limit(limit);
}

export async function deleteOldOpsEvents(db: Db, now = new Date()): Promise<void> {
  await db.delete(opsEvents).where(lt(opsEvents.time, new Date(now.getTime() - OPS_EVENTS_RETENTION_DAYS * 86_400_000)));
}
