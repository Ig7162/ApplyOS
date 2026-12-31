import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, userSettings } from "@/db/schema";
import { LIVE_STATUSES } from "@/domain/application-status";

/** The submit lock (domain/submit-lock.ts). `claimSubmit` reads the column itself, inside its transaction. */

export async function isSubmitLocked(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.select({ locked: userSettings.submitLock }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return row?.locked ?? false;
}

/** `userId` must come from verifySession(). */
export async function saveSubmitLock(db: Db, userId: string, locked: boolean, now = new Date()): Promise<void> {
  await db
    .insert(userSettings)
    .values({ userId, submitLock: locked })
    .onConflictDoUpdate({ target: userSettings.userId, set: { submitLock: locked, updatedAt: now } });
}

/** The user's live runs, so the gateway can be told to read the lock again at once. */
export async function listLiveRuns(db: Db, userId: string) {
  return db
    .select({ id: applications.id, status: applications.status, attempt: applications.attemptCount })
    .from(applications)
    .where(and(eq(applications.userId, userId), inArray(applications.status, [...LIVE_STATUSES])));
}
