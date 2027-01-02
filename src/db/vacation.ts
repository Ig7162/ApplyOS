/** Owner-scoped vacation setting, and who is away (for the worker). */
import { eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getOvernightSettings } from "@/db/overnight-settings";
import { userSettings } from "@/db/schema";
import { localDay } from "@/domain/outcomes";
import { onVacation } from "@/domain/vacation";

export interface Vacation {
  /** In effect right now. */
  on: boolean;
  until: string | null;
}

export async function getVacation(db: Db, userId: string, now = new Date()): Promise<Vacation> {
  const [row] = await db.select({ on: userSettings.vacationOn, until: userSettings.vacationUntil }).from(userSettings).where(eq(userSettings.userId, userId));
  if (!row?.on) return { on: false, until: null };
  const { timeZone } = await getOvernightSettings(db, userId);
  return { on: onVacation(true, row.until, now, timeZone), until: row.until };
}

export async function setVacation(db: Db, userId: string, input: { on: boolean; until: string | null }, now = new Date()): Promise<{ ok: true } | { ok: false; error: string }> {
  const until = input.on ? input.until : null;
  if (until !== null) {
    const { timeZone } = await getOvernightSettings(db, userId);
    const real = /^\d{4}-\d{2}-\d{2}$/.test(until) && !Number.isNaN(Date.parse(`${until}T00:00:00Z`)) && new Date(`${until}T00:00:00Z`).toISOString().startsWith(until);
    if (!real || until < localDay(now, timeZone)) return { ok: false, error: "Pick today or a later day." };
  }
  const set = { vacationOn: input.on, vacationUntil: until };
  await db.insert(userSettings).values({ userId, ...set }).onConflictDoUpdate({ target: userSettings.userId, set });
  return { ok: true };
}

/** Deliberately across users: the worker serves everyone. */
export async function listVacationers(db: Db, now = new Date()): Promise<Set<string>> {
  const rows = await db.select({ userId: userSettings.userId }).from(userSettings).where(eq(userSettings.vacationOn, true));
  const away = new Set<string>();
  for (const { userId } of rows) if ((await getVacation(db, userId, now)).on) away.add(userId);
  return away;
}
