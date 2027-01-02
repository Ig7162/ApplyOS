import { and, eq, ne } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { overnightHoldDelay } from "@/db/overnight";
import { heldForReadiness } from "@/db/site-readiness";
import { listVacationers } from "@/db/vacation";
import { heldGroups, xrayWaitingIds } from "@/db/xray-batch";
import { applications } from "@/db/schema";

/**
 * Whether any user's OTHER queued application could be claimed now (held ones only once released for the running
 * night). Deliberately across users: the runners are shared. Returns only a boolean.
 */
export async function hasClaimableQueued(db: Db, applicationId: string, now: Date): Promise<boolean> {
  const rows = await db
    .select({ id: applications.id, userId: applications.userId, hold: applications.overnightHold, night: applications.overnightNight })
    .from(applications)
    .where(and(eq(applications.status, "QUEUED"), ne(applications.id, applicationId)));
  // Waiting on answers about its form, or held back: not claimable now.
  const waiting = await xrayWaitingIds(db, now);
  const away = await listVacationers(db, now);
  for (const r of rows) if (away.has(r.userId)) waiting.add(r.id);
  for (const userId of new Set(rows.map((r) => r.userId))) {
    for (const g of await heldGroups(db, userId, now)) for (const id of g.applicationIds) waiting.add(id);
    // Not ready: it will not be started either.
    for (const id of (await heldForReadiness(db, userId, { now }).catch(() => new Map<string, string>())).keys()) waiting.add(id);
  }
  const queued = rows.filter((r) => !waiting.has(r.id));
  if (queued.some((q) => !q.hold)) return true;
  for (const q of queued) if ((await overnightHoldDelay(db, q.userId, q.night, now)) === null) return true;
  return false;
}
