/** Reads for "Free the slot" (domain/free-slot.ts). */
import { and, eq, ne } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { overnightHoldDelay } from "@/db/overnight";
import { heldGroups, xrayWaitingIds } from "@/db/xray-batch";
import { applications, userSettings } from "@/db/schema";
import { DEFAULT_FREE_SLOT_MINUTES, freeSlotAfterSchema } from "@/domain/free-slot";

/** Null = off. A user with no settings row gets the default. */
export async function getFreeSlotAfterMinutes(db: Db, userId: string): Promise<number | null> {
  const [row] = await db.select({ m: userSettings.freeSlotAfterMinutes }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return row ? row.m || null : DEFAULT_FREE_SLOT_MINUTES;
}

export async function setFreeSlotAfterMinutes(db: Db, userId: string, raw: unknown): Promise<number> {
  const freeSlotAfterMinutes = freeSlotAfterSchema.parse(raw);
  await db
    .insert(userSettings)
    .values({ userId, freeSlotAfterMinutes })
    .onConflictDoUpdate({ target: userSettings.userId, set: { freeSlotAfterMinutes, updatedAt: new Date() } });
  return freeSlotAfterMinutes;
}

/**
 * Whether any user's OTHER queued application could be claimed now (held ones only once released for the running
 * night). Deliberately across users: the runners are shared. Returns only a boolean.
 */
export async function hasClaimableQueued(db: Db, applicationId: string, now: Date): Promise<boolean> {
  const rows = await db
    .select({ id: applications.id, userId: applications.userId, hold: applications.overnightHold, night: applications.overnightNight })
    .from(applications)
    .where(and(eq(applications.status, "QUEUED"), ne(applications.id, applicationId)));
  // Waiting on answers about its form, or held after a bad test run: not claimable now.
  const waiting = await xrayWaitingIds(db, now);
  for (const userId of new Set(rows.map((r) => r.userId))) for (const g of await heldGroups(db, userId, now)) for (const id of g.applicationIds) waiting.add(id);
  const queued = rows.filter((r) => !waiting.has(r.id));
  if (queued.some((q) => !q.hold)) return true;
  for (const q of queued) if ((await overnightHoldDelay(db, q.userId, q.night, now)) === null) return true;
  return false;
}
