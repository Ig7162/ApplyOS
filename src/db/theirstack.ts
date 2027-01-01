/** TheirStack poll state, the daily and monthly credit counts, and its roles as postings. Server-wide shared data; no user data. */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { boardTwins, mergeListTwins } from "@/db/simplify-feed";
import { jobPostings, jobSources, theirstackState, theirstackUsage } from "@/db/schema";
import { jobSignalsSchema } from "@/domain/job-signals";
import { usageDay, usageMonth, type TheirStackRow } from "@/domain/theirstack";

const SLUG = "theirstack:jobs";
/** 10 a day for the longest month. */
export const DEFAULT_MONTHLY_CAP = 310;

export type TheirStackState = typeof theirstackState.$inferSelect;

export async function ensureTheirStackState(db: Db): Promise<TheirStackState> {
  await db.insert(theirstackState).values({ id: 1, monthlyCap: DEFAULT_MONTHLY_CAP }).onConflictDoNothing({ target: theirstackState.id });
  const [row] = await db.select().from(theirstackState).where(eq(theirstackState.id, 1)).limit(1);
  if (!row) throw new Error("theirstack state missing");
  return row;
}

export async function saveTheirStackState(db: Db, patch: Partial<Omit<TheirStackState, "id" | "updatedAt">>): Promise<void> {
  await db.update(theirstackState).set(patch).where(eq(theirstackState.id, 1));
}

/** Written when the worker starts. A new key or cap deserves a fresh try, so backoff is cleared. */
export async function configureTheirStack(db: Db, enabled: boolean, monthlyCap: number): Promise<void> {
  await ensureTheirStackState(db);
  await saveTheirStackState(db, { enabled, monthlyCap, failures: 0, backoffUntil: null, errorCode: null });
}

export interface CreditCaps {
  readonly monthly: number;
  readonly daily: number;
}

/** One search's part of a day: `limit` is the most it may have taken today (see `searchShare`). */
export interface SearchShare {
  readonly kind: string;
  readonly limit: number;
}

/**
 * `theirstack_usage` holds one count per period: the UTC month ("2027-01"), the UTC day ("2027-01-01") and each
 * search's part of the day ("2027-01-01/local").
 */
const periods = (now: Date, kind?: string) => [usageMonth(now), usageDay(now), ...(kind ? [`${usageDay(now)}/${kind}`] : [])];

const usable = (n: number) => Number.isSafeInteger(n) && n >= 0;

/**
 * Takes up to `want` credits from what is left this month and today, before a request is made. Returns how many were
 * taken. All counts move in one transaction under row locks; a limit that is not a whole number takes nothing.
 */
export async function reserveCredits(db: Db, now: Date, want: number, caps: CreditCaps, share?: SearchShare): Promise<number> {
  const limits = [caps.monthly, caps.daily, ...(share ? [share.limit] : [])];
  if (![want, ...limits].every(usable)) return 0;
  const keys = periods(now, share?.kind);
  return db.transaction(async (tx) => {
    await tx.insert(theirstackUsage).values(keys.map((month) => ({ month }))).onConflictDoNothing({ target: theirstackUsage.month });
    // Locked in key order, so two reservations cannot deadlock.
    const rows = await tx
      .select({ period: theirstackUsage.month, credits: theirstackUsage.credits })
      .from(theirstackUsage)
      .where(inArray(theirstackUsage.month, keys))
      .orderBy(theirstackUsage.month)
      .for("update");
    const used = new Map(rows.map((r) => [r.period, r.credits]));
    const take = Math.max(0, Math.min(want, ...keys.map((k, i) => (limits[i] ?? 0) - (used.get(k) ?? 0))));
    if (take > 0) await tx.update(theirstackUsage).set({ credits: sql`${theirstackUsage.credits} + ${take}` }).where(inArray(theirstackUsage.month, keys));
    return take;
  });
}

/** Gives back what a request did not use (or, if negative, counts what it returned beyond what was asked). */
export async function settleCredits(db: Db, now: Date, unused: number, kind?: string): Promise<void> {
  if (unused === 0) return;
  await db
    .update(theirstackUsage)
    .set({ credits: sql`greatest(${theirstackUsage.credits} - ${unused}, 0)` })
    .where(inArray(theirstackUsage.month, periods(now, kind)));
}

async function usedIn(db: Db, period: string): Promise<number> {
  const [row] = await db.select({ credits: theirstackUsage.credits }).from(theirstackUsage).where(eq(theirstackUsage.month, period)).limit(1);
  return row?.credits ?? 0;
}

export interface TheirStackStatus {
  enabled: boolean;
  used: number;
  cap: number;
  usedToday: number;
  dailyCap: number;
  errorCode: string | null;
  lastSuccessAt: Date | null;
}

export async function getTheirStackStatus(db: Db, now: Date, dailyCap: number): Promise<TheirStackStatus> {
  const [row] = await db.select().from(theirstackState).where(eq(theirstackState.id, 1)).limit(1);
  return {
    enabled: row?.enabled ?? false,
    used: await usedIn(db, usageMonth(now)),
    cap: row?.monthlyCap ?? DEFAULT_MONTHLY_CAP,
    usedToday: await usedIn(db, usageDay(now)),
    dailyCap,
    errorCode: row?.errorCode ?? null,
    lastSuccessAt: row?.lastSuccessAt ?? null,
  };
}

async function ensureSource(db: Db): Promise<string> {
  await db.insert(jobSources).values({ ats: "THEIRSTACK", slug: SLUG, label: "TheirStack" }).onConflictDoNothing({ target: [jobSources.ats, jobSources.slug] });
  const [row] = await db.select({ id: jobSources.id }).from(jobSources).where(and(eq(jobSources.ats, "THEIRSTACK"), eq(jobSources.slug, SLUG))).limit(1);
  if (!row) throw new Error("theirstack source missing");
  return row.id;
}

/**
 * Same rules as the SimplifyJobs list: a role another source already holds is only tagged; the rest become TheirStack's
 * own postings. The answer is only what is new, so nothing is ever closed here (the staleness sweep ends old ones).
 * Returns how many roles are new to ApplyOS or newly tagged.
 */
export async function storeTheirStackRows(db: Db, rows: readonly TheirStackRow[], now: Date): Promise<number> {
  const unique = [...new Map(rows.map((r) => [r.urlNormalized, r])).values()];
  if (unique.length === 0) return 0;
  const sourceId = await ensureSource(db);
  return db.transaction(async (tx) => {
    // Our own copy is not a twin: it is updated below.
    const twins = await boardTwins(tx, unique.map((r) => r.urlNormalized), ["THEIRSTACK"]);
    let added = 0;
    for (const row of unique) {
      const twin = twins.get(row.urlNormalized);
      if (twin) {
        if (twin.theirstackAt) continue;
        await tx.update(jobPostings).set({ theirstackListedAt: now }).where(eq(jobPostings.id, twin.id));
        added += 1;
        continue;
      }
      const values = {
        company: row.company, title: row.title, location: row.location, country: row.country, remote: row.remote,
        minYears: row.minYears, signals: jobSignalsSchema.parse(row.signals), lastSeenAt: now,
      };
      const inserted = await tx
        .insert(jobPostings)
        .values({
          ...values, sourceId, externalId: row.urlNormalized, url: row.url, urlNormalized: row.urlNormalized,
          postedAt: row.postedAt, theirstackListedAt: now, firstSeenAt: now,
        })
        .onConflictDoUpdate({ target: [jobPostings.sourceId, jobPostings.externalId], set: { ...values, closedAt: null } })
        .returning({ firstSeenAt: jobPostings.firstSeenAt });
      if (inserted[0]?.firstSeenAt.getTime() === now.getTime()) added += 1;
    }
    return added;
  });
}

/** A company board or the SimplifyJobs list now has a role TheirStack added first: theirs takes over. */
export async function mergeTheirStackTwins(db: Db, now: Date): Promise<number> {
  const [row] = await db.select({ id: jobSources.id }).from(jobSources).where(and(eq(jobSources.ats, "THEIRSTACK"), eq(jobSources.slug, SLUG))).limit(1);
  return row ? mergeListTwins(db, row.id, ["THEIRSTACK"], now) : 0;
}
