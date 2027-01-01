/**
 * Reads for closing-soon priority (domain/closing-soon.ts). Postings and their history are shared public data; anything
 * about an application or a match is looked up by the caller's own ids.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { transitionApplication, TransitionConflictError, type Db } from "@/db/application-transitions";
import { boardTwins } from "@/db/simplify-feed";
import { applications, jobMatches, jobPostings, jobSources } from "@/db/schema";
import { estimateClosing, type ClosingEstimate, type LifetimeHistory, type LifetimeStats, type UrgencyPosting } from "@/domain/closing-soon";

const columns = {
  urlNormalized: jobPostings.urlNormalized,
  sourceId: jobPostings.sourceId,
  postedAt: jobPostings.postedAt,
  atsUpdatedAt: jobPostings.atsUpdatedAt,
  firstSeenAt: jobPostings.firstSeenAt,
  simplifyListedAt: jobPostings.simplifyListedAt,
  closedAt: jobPostings.closedAt,
};

/**
 * Median days a closed posting stayed up, per source and overall. A posting closed by the staleness sweep was really gone
 * around when it was last seen, so the close time is capped at two days after that.
 */
export async function lifetimeHistory(db: Db): Promise<LifetimeHistory> {
  const lived = sql`extract(epoch from (least(${jobPostings.closedAt}, ${jobPostings.lastSeenAt} + interval '2 days') - coalesce(${jobPostings.postedAt}, ${jobPostings.firstSeenAt}))) / 86400`;
  const query = sql`
    select source_id, count(*)::int as samples, percentile_cont(0.5) within group (order by days) as median
    from (select ${jobPostings.sourceId} as source_id, ${lived} as days from ${jobPostings} where ${jobPostings.closedAt} is not null
      -- TheirStack roles are only closed for not being seen again, and the GitHub lists trim by age: neither says how long a role was up.
      and ${jobPostings.sourceId} not in (select ${jobSources.id} from ${jobSources} where ${jobSources.ats} in ('THEIRSTACK', 'GITHUB'))) closed
    where days > 0
    group by grouping sets ((source_id), ())`;
  const result: unknown = await db.execute(query);
  // postgres-js returns the rows themselves; PGlite wraps them.
  const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as { source_id: string | null; samples: number; median: number | string | null }[];
  const bySource = new Map<string, LifetimeStats>();
  let global: LifetimeStats | null = null;
  for (const r of rows) {
    if (r.median === null) continue;
    const stats = { samples: Number(r.samples), medianDays: Number(r.median) };
    if (r.source_id === null) global = stats;
    else bySource.set(r.source_id, stats);
  }
  return { bySource, global };
}

/** For a caller that only asks whether a posting is closed: skips reading the history. */
export const NO_HISTORY: LifetimeHistory = { bySource: new Map(), global: null };

/** By normalized job URL. A URL with no known posting is absent (neutral). */
export async function estimateByUrl(db: Db, urls: readonly string[], now: Date, known?: LifetimeHistory): Promise<Map<string, ClosingEstimate>> {
  const out = new Map<string, ClosingEstimate>();
  if (urls.length === 0) return out;
  const found = await db.select(columns).from(jobPostings).where(inArray(jobPostings.urlNormalized, [...new Set(urls)]));
  if (found.length === 0) return out;
  const copies = new Map<string, UrgencyPosting[]>();
  for (const p of found) copies.set(p.urlNormalized, [...(copies.get(p.urlNormalized) ?? []), p]);

  // A SimplifyJobs copy is closed when the company board takes the role over, sometimes under another address.
  const allClosed = [...copies].filter(([, list]) => list.every((p) => p.closedAt !== null)).map(([url]) => url);
  const twins = await boardTwins(db, allClosed);
  if (twins.size > 0) {
    const rows = await db.select({ id: jobPostings.id, ...columns }).from(jobPostings).where(inArray(jobPostings.id, [...twins.values()].map((t) => t.id)));
    for (const [url, twin] of twins) {
      const row = rows.find((r) => r.id === twin.id);
      if (row) copies.get(url)?.push(row);
    }
  }

  const history = known ?? (await lifetimeHistory(db));
  for (const [url, list] of copies) {
    const estimate = estimateClosing(list, history, now);
    if (estimate) out.set(url, estimate);
  }
  return out;
}

/** By application id, owner-scoped. */
export async function estimateForApplications(db: Db, userId: string, ids: readonly string[], now: Date): Promise<Map<string, ClosingEstimate>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: applications.id, url: applications.jobUrlNormalized })
    .from(applications)
    .where(and(eq(applications.userId, userId), inArray(applications.id, [...ids])));
  return keyed(rows, await estimateByUrl(db, rows.map((r) => r.url), now));
}

/** By job match id, owner-scoped. */
export async function estimateForMatches(db: Db, userId: string, ids: readonly string[], now: Date): Promise<Map<string, ClosingEstimate>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: jobMatches.id, url: jobPostings.urlNormalized })
    .from(jobMatches)
    .innerJoin(jobPostings, eq(jobPostings.id, jobMatches.postingId))
    .where(and(eq(jobMatches.userId, userId), inArray(jobMatches.id, [...ids])));
  return keyed(rows, await estimateByUrl(db, rows.map((r) => r.url), now));
}

function keyed(rows: readonly { id: string; url: string }[], byUrl: ReadonlyMap<string, ClosingEstimate>) {
  return new Map(rows.flatMap((r) => {
    const estimate = byUrl.get(r.url);
    return estimate ? [[r.id, estimate] as const] : [];
  }));
}

export const POSTING_CLOSED_REASON = "The job posting closed before this run started. You can still retry it.";

/** QUEUED -> FAILED(POSTING_CLOSED) for a run that never started. False if it moved on meanwhile. */
export async function failAsClosed(db: Db, applicationId: string): Promise<boolean> {
  try {
    await transitionApplication(db, {
      id: applicationId, from: "QUEUED", to: "FAILED", actor: "SYSTEM", expectedAttempt: 0,
      failureCode: "POSTING_CLOSED", failureReason: POSTING_CLOSED_REASON, message: POSTING_CLOSED_REASON,
    });
    return true;
  } catch (e) {
    if (e instanceof TransitionConflictError) return false;
    throw e;
  }
}
