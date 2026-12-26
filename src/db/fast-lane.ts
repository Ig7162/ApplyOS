/** Reads for the fast lane (domain/fast-lane.ts). Across users on purpose: the runners are shared. Returns a boolean. */
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications } from "@/db/schema";
import { yieldsToFastLane } from "@/domain/fast-lane";

export async function fastLaneAhead(db: Db, self: { id: string; fastLane: boolean }, now: Date): Promise<boolean> {
  if (self.fastLane) return false;
  const queued = await db
    .select({ id: applications.id, fastLane: applications.fastLane, overnightHold: applications.overnightHold, queuedAt: applications.queuedAt })
    .from(applications)
    .where(and(eq(applications.status, "QUEUED"), eq(applications.fastLane, true)));
  return yieldsToFastLane(self, queued, now);
}
