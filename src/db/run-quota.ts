/** The per-user daily run cap. Counts runs the user starts (queue, add, retry), not the worker's own network retries. */
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/application-transitions";
import { runUsage, userSettings } from "@/db/schema";

export const DEFAULT_DAILY_RUN_CAP = 25;
export const dailyRunCapSchema = z.coerce.number().int().min(1).max(100);

/** The cap resets at midnight UTC (no time zone is stored for users). */
const utcDay = (now: Date) => now.toISOString().slice(0, 10);

export async function getDailyRunCap(db: Db, userId: string): Promise<number> {
  const [row] = await db.select({ cap: userSettings.dailyRunCap }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return row?.cap ?? DEFAULT_DAILY_RUN_CAP;
}

export async function setDailyRunCap(db: Db, userId: string, raw: unknown): Promise<number> {
  const cap = dailyRunCapSchema.parse(raw);
  await db
    .insert(userSettings)
    .values({ userId, dailyRunCap: cap })
    .onConflictDoUpdate({ target: userSettings.userId, set: { dailyRunCap: cap, updatedAt: new Date() } });
  return cap;
}

export async function getRunsUsedToday(db: Db, userId: string, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ used: runUsage.used })
    .from(runUsage)
    .where(and(eq(runUsage.userId, userId), eq(runUsage.day, utcDay(now))))
    .limit(1);
  return row?.used ?? 0;
}

export function dailyCapMessage(cap: number): string {
  return `Daily limit of ${cap} runs reached. It resets at midnight UTC; you can change the limit on the Jobs page.`;
}

export type SlotResult<T> = { allowed: true; value: T } | { allowed: false; cap: number };

/**
 * Takes one slot (atomically, so parallel requests cannot pass the cap), runs `start`, and gives the slot back when
 * `started` says nothing new was queued or `start` throws.
 */
export async function withRunSlot<T>(db: Db, userId: string, now: Date, start: () => Promise<T>, started: (value: T) => boolean): Promise<SlotResult<T>> {
  const cap = await getDailyRunCap(db, userId);
  const day = utcDay(now);
  const reserved = await db
    .insert(runUsage)
    .values({ userId, day, used: 1 })
    .onConflictDoUpdate({ target: [runUsage.userId, runUsage.day], set: { used: sql`${runUsage.used} + 1` }, setWhere: lt(runUsage.used, cap) })
    .returning({ used: runUsage.used });
  if (reserved.length === 0) return { allowed: false, cap };

  let keep = false;
  try {
    const value = await start();
    keep = started(value);
    return { allowed: true, value };
  } finally {
    if (!keep) {
      await db
        .update(runUsage)
        .set({ used: sql`${runUsage.used} - 1` })
        .where(and(eq(runUsage.userId, userId), eq(runUsage.day, day), gt(runUsage.used, 0)));
    }
  }
}
