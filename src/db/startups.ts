/** Startup companies (shared, public data) and the per-user auto-watch opt-in. */
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { upsertPostings, recordSourceSuccess } from "@/db/jobs";
import { jobMatches, jobPostings, jobSources, jobWatchCompanies, startupCompanies, userSettings } from "@/db/schema";
import { MAX_WATCHED, suggestCompanies } from "@/db/watchlist";
import { companyKey } from "@/domain/job-bridge";
import { startupTokens, type StartupListing } from "@/domain/startups";
import { isWatchAts, type WatchAts } from "@/domain/watch-url";
import type { NormalizedPosting } from "@/lib/ats-fetchers";

/** Job sources startup discovery may create, on top of MAX_JOB_SOURCES. Each one is read by every job sync. */
export const MAX_STARTUP_SOURCES = 600;

const DAY_MS = 24 * 60 * 60_000;
export const RETRY_NONE_MS = 30 * DAY_MS;

export type StartupCompany = typeof startupCompanies.$inferSelect;

/** When the list was last read; null if never. */
export async function lastListedAt(db: Db, source: string): Promise<Date | null> {
  const [row] = await db.select({ at: startupCompanies.listedAt }).from(startupCompanies)
    .where(eq(startupCompanies.source, source)).orderBy(sql`${startupCompanies.listedAt} desc`).limit(1);
  return row?.at ?? null;
}

/** Stores a fresh read of a list. Companies no longer on it stop being tried; their resolution state is kept. */
export async function saveStartupList(db: Db, source: string, listings: readonly StartupListing[], now: Date): Promise<void> {
  for (let i = 0; i < listings.length; i += 300) {
    await db
      .insert(startupCompanies)
      .values(listings.slice(i, i + 300).map((c) => ({ ...c, source, active: true, listedAt: now })))
      .onConflictDoUpdate({
        target: [startupCompanies.source, startupCompanies.slug],
        set: {
          name: sql`excluded.name`, websiteHost: sql`excluded.website_host`, batch: sql`excluded.batch`, stage: sql`excluded.stage`,
          teamSize: sql`excluded.team_size`, industries: sql`excluded.industries`, priority: sql`excluded.priority`,
          launchedAt: sql`excluded.launched_at`, active: true, listedAt: now, updatedAt: now,
        },
      });
  }
  await db.update(startupCompanies).set({ active: false, updatedAt: now })
    .where(and(eq(startupCompanies.source, source), eq(startupCompanies.active, true), lt(startupCompanies.listedAt, now)));
}

/** Unresolved companies whose turn has come: NC first, then the US, newest launches first. */
export async function listDueStartups(db: Db, now: Date, limit: number): Promise<StartupCompany[]> {
  return db.select().from(startupCompanies)
    .where(and(
      eq(startupCompanies.active, true),
      isNull(startupCompanies.sourceId),
      or(isNull(startupCompanies.nextTryAt), lte(startupCompanies.nextTryAt, now)),
    ))
    .orderBy(asc(startupCompanies.priority), sql`${startupCompanies.lastTriedAt} asc nulls first`, sql`${startupCompanies.launchedAt} desc nulls last`, asc(startupCompanies.slug))
    .limit(limit);
}

export async function countStartupSources(db: Db): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(jobSources).where(eq(jobSources.startup, true));
  return row?.n ?? 0;
}

async function linkSource(db: Db, company: StartupCompany, sourceId: string, ats: WatchAts, token: string, now: Date): Promise<"found" | "duplicate"> {
  const [taken] = await db.select({ id: startupCompanies.id }).from(startupCompanies).where(eq(startupCompanies.sourceId, sourceId)).limit(1);
  const outcome = taken ? "duplicate" : "found";
  await db.update(startupCompanies).set({
    boardAts: ats, boardToken: token, sourceId: taken ? null : sourceId, outcome, failures: 0, lastTriedAt: now,
    nextTryAt: taken ? new Date(now.getTime() + RETRY_NONE_MS) : null, updatedAt: now,
  }).where(eq(startupCompanies.id, company.id));
  return outcome;
}

/** A board already in the shared list under the same company name: link it without any request. */
export async function linkKnownSource(db: Db, company: StartupCompany, now: Date): Promise<boolean> {
  const tokens = startupTokens(company);
  if (tokens.length === 0) return false;
  const rows = await db.select({ id: jobSources.id, ats: jobSources.ats, slug: jobSources.slug, label: jobSources.label })
    .from(jobSources).where(inArray(sql`lower(${jobSources.slug})`, tokens));
  const key = companyKey(company.name);
  const hit = rows.find((r) => isWatchAts(r.ats) && companyKey(r.label) === key);
  return hit !== undefined && isWatchAts(hit.ats) && (await linkSource(db, company, hit.id, hit.ats, hit.slug, now)) === "found";
}

/** A board answered: share it as a job source (within the cap) and store the postings just read. */
export async function saveStartupBoard(
  db: Db,
  company: StartupCompany,
  board: { ats: WatchAts; token: string; postings: readonly NormalizedPosting[] },
  now: Date,
): Promise<"found" | "duplicate" | "capped"> {
  const [existing] = await db.select({ id: jobSources.id }).from(jobSources)
    .where(and(eq(jobSources.ats, board.ats), eq(sql`lower(${jobSources.slug})`, board.token.toLowerCase()))).limit(1);
  let sourceId = existing?.id;
  if (!sourceId) {
    if ((await countStartupSources(db)) >= MAX_STARTUP_SOURCES) {
      await db.update(startupCompanies).set({
        boardAts: board.ats, boardToken: board.token, outcome: "capped", lastTriedAt: now, nextTryAt: new Date(now.getTime() + RETRY_NONE_MS), updatedAt: now,
      }).where(eq(startupCompanies.id, company.id));
      return "capped";
    }
    const [created] = await db.insert(jobSources).values({ ats: board.ats, slug: board.token, label: company.name, startup: true }).returning({ id: jobSources.id });
    sourceId = created!.id;
  }
  const outcome = await linkSource(db, company, sourceId, board.ats, board.token, now);
  await upsertPostings(db, sourceId, board.postings, now);
  await recordSourceSuccess(db, sourceId, now);
  return outcome;
}

/** No board (retry monthly), or a failed try (1, 2, 4 ... days, at most 30). */
export async function saveStartupMiss(db: Db, company: StartupCompany, outcome: "none" | "error", now: Date): Promise<void> {
  const failures = outcome === "error" ? company.failures + 1 : 0;
  const wait = outcome === "none" ? RETRY_NONE_MS : Math.min(RETRY_NONE_MS, DAY_MS * 2 ** Math.min(failures - 1, 10));
  await db.update(startupCompanies)
    .set({ outcome, failures, lastTriedAt: now, nextTryAt: new Date(now.getTime() + wait), updatedAt: now })
    .where(eq(startupCompanies.id, company.id));
}

/* ------------------------------- per user --------------------------------- */

export async function getAutoWatchStartups(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.select({ on: userSettings.autoWatchStartups }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return row?.on ?? false;
}

export async function setAutoWatchStartups(db: Db, userId: string, on: boolean): Promise<void> {
  await db.insert(userSettings).values({ userId, autoWatchStartups: on })
    .onConflictDoUpdate({ target: userSettings.userId, set: { autoWatchStartups: on, updatedAt: new Date() } });
}

/**
 * Startups with an open role this user has not decided on become watchlist suggestions, or are watched outright when
 * the user opted in. Companies the user removed stay removed. Returns how many rows were added or switched on.
 */
export async function offerStartupWatches(db: Db, userId: string): Promise<number> {
  const rows = await db
    .selectDistinct({ ats: startupCompanies.boardAts, token: jobSources.slug, name: startupCompanies.name, priority: startupCompanies.priority })
    .from(jobMatches)
    .innerJoin(jobPostings, eq(jobPostings.id, jobMatches.postingId))
    .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
    .innerJoin(startupCompanies, eq(startupCompanies.sourceId, jobSources.id))
    .where(and(eq(jobMatches.userId, userId), inArray(jobMatches.status, ["NEW", "SAVED"]), isNull(jobPostings.closedAt), isNotNull(startupCompanies.boardAts)))
    .orderBy(asc(startupCompanies.priority), asc(startupCompanies.name));
  const boards = rows.flatMap((r) => (r.ats && isWatchAts(r.ats) ? [{ ats: r.ats, token: r.token, name: r.name, links: 1 }] : []));
  if (!(await getAutoWatchStartups(db, userId))) return suggestCompanies(db, userId, boards);

  const mine = await db
    .select({ id: jobWatchCompanies.id, ats: jobWatchCompanies.ats, token: jobWatchCompanies.token, suggested: jobWatchCompanies.suggested, removedAt: jobWatchCompanies.removedAt })
    .from(jobWatchCompanies)
    .where(eq(jobWatchCompanies.userId, userId));
  const have = new Map(mine.map((w) => [`${w.ats}:${w.token.toLowerCase()}`, w]));
  let room = MAX_WATCHED - mine.filter((w) => !w.suggested && !w.removedAt).length;
  let added = 0;
  for (const b of boards) {
    if (room <= 0) break;
    const row = have.get(`${b.ats}:${b.token.toLowerCase()}`);
    if (row && (row.removedAt || !row.suggested)) continue;
    if (row) {
      await db.update(jobWatchCompanies).set({ suggested: false, enabled: true, updatedAt: new Date() })
        .where(and(eq(jobWatchCompanies.userId, userId), eq(jobWatchCompanies.id, row.id)));
    } else {
      await db.insert(jobWatchCompanies).values({ userId, ats: b.ats, token: b.token, name: b.name, addedVia: "discovered" }).onConflictDoNothing();
    }
    room -= 1;
    added += 1;
  }
  return added;
}
