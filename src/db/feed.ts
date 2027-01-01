/** Data access for the real-time feed: poll state, alerts, opt-ins and auto-queue. */
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/application-transitions";
import { getJobSearches } from "@/db/job-searches";
import { companySql, freshnessSql, getFitProfile, queueJobMatches } from "@/db/jobs";
import { jobMatches, jobPostings, jobSources, jobWatchCompanies, notifications, userSettings, users } from "@/db/schema";
import { freshnessOf, FRESH_WINDOW_MS, type Freshness } from "@/domain/freshness";
import { isBlockedSite } from "@/domain/job-posting";
import { canonicalJobLink, jobKey, urlVariants } from "@/domain/simplify-feed";
import { bestScoreFit, matchPosting } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { isWatchAts, type WatchAts } from "@/domain/watch-url";

export const DIGEST_EVERY_MS = 30 * 60_000;
const NOTIFICATION_RETENTION_MS = 30 * 24 * 60 * 60_000;

/* ------------------------------- poll state ------------------------------- */

export interface FeedSource {
  id: string;
  ats: WatchAts;
  token: string;
  etag: string | null;
  lastModified: string | null;
  failures: number;
}

const watching = and(eq(jobWatchCompanies.enabled, true), eq(jobWatchCompanies.suggested, false), isNull(jobWatchCompanies.removedAt));
const watchesSource = and(eq(jobWatchCompanies.ats, jobSources.ats), eq(jobWatchCompanies.token, jobSources.slug), watching);

/** Boards at least one user watches and that are not backing off, least recently polled first. */
export async function listFeedSources(db: Db, now: Date): Promise<FeedSource[]> {
  const rows = await db
    .select({
      id: jobSources.id, ats: jobSources.ats, token: jobSources.slug, etag: jobSources.feedEtag,
      lastModified: jobSources.feedLastModified, failures: jobSources.feedFailures,
    })
    .from(jobSources)
    .where(and(
      or(isNull(jobSources.feedBackoffUntil), lte(jobSources.feedBackoffUntil, now)),
      sql`exists (select 1 from ${jobWatchCompanies} where ${watchesSource})`,
    ))
    .orderBy(sql`${jobSources.feedCheckedAt} asc nulls first`, asc(jobSources.slug));
  return rows.flatMap((r) => (isWatchAts(r.ats) ? [{ ...r, ats: r.ats }] : []));
}

export interface PollRecord {
  status: string;
  etag: string | null;
  lastModified: string | null;
  failures: number;
  backoffUntil: Date | null;
}

export async function recordPoll(db: Db, source: FeedSource, record: PollRecord, now: Date): Promise<void> {
  await db
    .update(jobSources)
    .set({ feedCheckedAt: now, feedEtag: record.etag, feedLastModified: record.lastModified, feedFailures: record.failures, feedBackoffUntil: record.backoffUntil })
    .where(eq(jobSources.id, source.id));
  await db
    .update(jobWatchCompanies)
    .set({ lastCheckedAt: now, lastStatus: record.status })
    .where(and(eq(jobWatchCompanies.ats, source.ats), eq(jobWatchCompanies.token, source.token), watching));
}

/** The board said "unchanged": its open postings are still there, so the staleness sweep must not close them. */
export async function touchOpenPostings(db: Db, sourceId: string, seenAt: Date): Promise<void> {
  await db.update(jobPostings).set({ lastSeenAt: seenAt }).where(and(eq(jobPostings.sourceId, sourceId), isNull(jobPostings.closedAt)));
}

export async function listWatchingUsers(db: Db): Promise<string[]> {
  const rows = await db.selectDistinct({ userId: jobWatchCompanies.userId }).from(jobWatchCompanies).where(watching);
  return rows.map((r) => r.userId);
}

/* --------------------------------- ingest --------------------------------- */

export interface FreshMatch {
  matchId: string;
  postingId: string;
  status: "NEW" | "SAVED" | "DISMISSED" | "QUEUED";
  company: string;
  title: string;
  url: string;
  fit: number;
  freshness: Freshness;
}

/**
 * Postings under a day old that fit the user's search, each with a match row and a fit score: those from watched
 * boards, and those that appeared on a job list. Idempotent: it reads current state, so it does not matter
 * which poll stored the posting first.
 */
export async function matchFreshPostings(db: Db, userId: string, now: Date): Promise<FreshMatch[]> {
  const columns = {
    postingId: jobPostings.id, title: jobPostings.title, location: jobPostings.location, country: jobPostings.country,
    remote: jobPostings.remote, minYears: jobPostings.minYears, signals: jobPostings.signals, url: jobPostings.url,
    postedAt: jobPostings.postedAt, atsUpdatedAt: jobPostings.atsUpdatedAt,
    firstSeenAt: jobPostings.firstSeenAt, simplifyListedAt: jobPostings.simplifyListedAt,
    theirstackListedAt: jobPostings.theirstackListedAt,
    githubListedAt: jobPostings.githubListedAt,
  };
  const since = new Date(now.getTime() - FRESH_WINDOW_MS);
  const watched = await db
    .select({ ...columns, company: sql<string>`coalesce(${jobPostings.company}, ${jobWatchCompanies.name})` })
    .from(jobPostings)
    .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
    .innerJoin(jobWatchCompanies, and(watchesSource, eq(jobWatchCompanies.userId, userId)))
    .where(and(isNull(jobPostings.closedAt), sql`${freshnessSql} >= ${since.toISOString()}::timestamptz`));
  const listed = await db
    .select({ ...columns, company: companySql })
    .from(jobPostings)
    .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
    .where(and(isNull(jobPostings.closedAt), or(gte(jobPostings.simplifyListedAt, since), gte(jobPostings.theirstackListedAt, since), gte(jobPostings.githubListedAt, since))));
  const rows = [...new Map([...listed, ...watched].map((r) => [r.postingId, r])).values()];
  if (rows.length === 0) return [];

  const searches = await getJobSearches(db, userId);
  const profile = await getFitProfile(db, userId, now);
  const fits = rows.flatMap((p) => {
    // Appearing on the list is news in itself, even when the role was posted earlier.
    const onList = [p.simplifyListedAt, p.theirstackListedAt, p.githubListedAt].some((at) => at !== null && at >= since);
    const freshness = onList ? { ...freshnessOf(p, now), fromAts: true } : freshnessOf(p, now);
    const scores = searches.flatMap((c) => {
      const m = matchPosting({ ...p, postedAt: freshness.at }, c, now);
      return m.ok ? [m.score] : [];
    });
    if (scores.length === 0) return [];
    const signals = jobSignalsSchema.safeParse(p.signals);
    const fit = bestScoreFit({ ...p, signals: signals.success ? signals.data : null }, searches, profile).score;
    return [{ ...p, freshness, score: Math.max(...scores), fit }];
  });

  const out: FreshMatch[] = [];
  for (const f of fits) {
    const [row] = await db
      .insert(jobMatches)
      .values({ userId, postingId: f.postingId, score: f.score, fitScore: f.fit })
      .onConflictDoUpdate({ target: [jobMatches.userId, jobMatches.postingId], set: { fitScore: f.fit } })
      .returning({ id: jobMatches.id, status: jobMatches.status });
    out.push({ matchId: row.id, postingId: f.postingId, status: row.status, company: f.company, title: f.title, url: f.url, fit: f.fit, freshness: f.freshness });
  }
  return out;
}

/* ------------------------------ notifications ----------------------------- */

/** One alert per (user, posting), ever, and none for a role already alerted under another posting. Returns the new ones. */
export async function createAlerts(db: Db, userId: string, matches: readonly FreshMatch[], minScore: number): Promise<{ title: string; company: string }[]> {
  const wanted = matches.filter((m) => m.fit >= minScore && m.freshness.fromAts && (m.status === "NEW" || m.status === "SAVED"));
  if (wanted.length === 0) return [];
  const told = await db.select({ url: notifications.url }).from(notifications).where(eq(notifications.userId, userId));
  const known = new Set(told.flatMap((n) => {
    const link = canonicalJobLink(n.url);
    return link ? [...urlVariants(link.urlNormalized), jobKey(link.urlNormalized)] : [];
  }));
  const unseen = wanted.filter((m) => {
    const link = canonicalJobLink(m.url);
    if (!link) return true;
    if (known.has(link.urlNormalized) || known.has(jobKey(link.urlNormalized))) return false;
    for (const v of urlVariants(link.urlNormalized)) known.add(v);
    known.add(jobKey(link.urlNormalized));
    return true;
  });
  if (unseen.length === 0) return [];
  const rows = await db
    .insert(notifications)
    .values(unseen.map((m) => ({ userId, postingId: m.postingId, title: m.title, company: m.company, url: m.url, score: m.fit })))
    .onConflictDoNothing({ target: [notifications.userId, notifications.postingId] })
    .returning({ title: notifications.title, company: notifications.company });
  return rows;
}

export async function listNotifications(db: Db, userId: string, limit = 20) {
  const items = await db
    .select({ id: notifications.id, kind: notifications.kind, title: notifications.title, company: notifications.company, url: notifications.url, score: notifications.score, readAt: notifications.readAt, createdAt: notifications.createdAt })
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt), asc(notifications.id))
    .limit(limit);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return { unread: n ?? 0, items };
}

export async function markNotificationsRead(db: Db, userId: string, now = new Date()): Promise<void> {
  await db.update(notifications).set({ readAt: now }).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
}

export async function deleteOldNotifications(db: Db, now: Date): Promise<void> {
  await db.delete(notifications).where(lt(notifications.createdAt, new Date(now.getTime() - NOTIFICATION_RETENTION_MS)));
}

/** Clears the NEW badge once matches have been on screen. */
export async function markMatchesSeen(db: Db, userId: string, matchIds: readonly string[], now = new Date()): Promise<void> {
  if (matchIds.length === 0) return;
  await db.update(jobMatches).set({ seenAt: now }).where(and(eq(jobMatches.userId, userId), inArray(jobMatches.id, [...matchIds]), isNull(jobMatches.seenAt)));
}

/* --------------------------------- opt-ins -------------------------------- */

export const feedSettingsSchema = z.object({ emailAlerts: z.boolean(), autoQueue: z.boolean() });
export type FeedSettings = z.infer<typeof feedSettingsSchema>;

export async function getFeedSettings(db: Db, userId: string): Promise<FeedSettings> {
  const [row] = await db
    .select({ emailAlerts: userSettings.feedEmailAlerts, autoQueue: userSettings.autoQueue })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return row ?? { emailAlerts: false, autoQueue: false };
}

export async function saveFeedSettings(db: Db, userId: string, raw: unknown): Promise<FeedSettings> {
  const s = feedSettingsSchema.parse(raw);
  const set = { feedEmailAlerts: s.emailAlerts, autoQueue: s.autoQueue };
  await db.insert(userSettings).values({ userId, ...set }).onConflictDoUpdate({ target: userSettings.userId, set: { ...set, updatedAt: new Date() } });
  return s;
}

/* ------------------------------- email digest ----------------------------- */

export interface Digest {
  to: string;
  items: { id: string; title: string; company: string; url: string }[];
}

/**
 * Takes the unsent alerts of an opted-in user, at most once per DIGEST_EVERY_MS. The throttle is claimed atomically
 * and the alerts are marked before sending, so two runs can never both send them.
 */
export async function claimDigest(db: Db, userId: string, now: Date): Promise<Digest | null> {
  const unsent = and(eq(notifications.userId, userId), eq(notifications.kind, "job"), isNull(notifications.emailedAt), sql`${notifications.createdAt} >= ${new Date(now.getTime() - FRESH_WINDOW_MS).toISOString()}::timestamptz`);
  const [pending] = await db.select({ id: notifications.id }).from(notifications).where(unsent).limit(1);
  if (!pending) return null;
  const claimed = await db
    .update(userSettings)
    .set({ feedDigestAt: now })
    .where(and(
      eq(userSettings.userId, userId),
      eq(userSettings.feedEmailAlerts, true),
      or(isNull(userSettings.feedDigestAt), lte(userSettings.feedDigestAt, new Date(now.getTime() - DIGEST_EVERY_MS))),
    ))
    .returning({ userId: userSettings.userId });
  if (claimed.length === 0) return null;
  const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return null;
  const items = await db
    .update(notifications)
    .set({ emailedAt: now })
    .where(unsent)
    .returning({ id: notifications.id, title: notifications.title, company: notifications.company, url: notifications.url });
  return { to: user.email, items };
}

/** The send failed: the alerts go into the next digest. */
export async function releaseDigest(db: Db, userId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.update(notifications).set({ emailedAt: null }).where(and(eq(notifications.userId, userId), inArray(notifications.id, [...ids]), isNotNull(notifications.emailedAt)));
}

/* -------------------------------- auto-queue ------------------------------ */

/** The matches worth queueing without being asked: NEW, at or above `minScore`, never LinkedIn or Indeed, best first. */
export function topMatchIds(matches: readonly FreshMatch[], minScore: number): string[] {
  return matches
    .filter((m) => m.status === "NEW" && m.fit >= minScore && !isBlockedSite(new URL(m.url).hostname))
    .sort((a, b) => b.fit - a.fit || b.freshness.at.getTime() - a.freshness.at.getTime())
    .map((m) => m.matchId);
}

/**
 * For an opted-in user: queue fresh NEW matches at or above `minScore`, best first, through the ordinary queue path
 * (daily cap, duplicates). Runs end in /review like any other; nothing is submitted.
 */
export async function autoQueueMatches(db: Db, userId: string, matches: readonly FreshMatch[], minScore: number, now: Date) {
  if (!(await getFeedSettings(db, userId)).autoQueue) return [];
  const ids = topMatchIds(matches, minScore);
  const result = await queueJobMatches(db, userId, ids, now, { skipNotReady: true, companyCap: true });
  if (result.queued.length > 0) {
    await db
      .update(jobMatches)
      .set({ autoQueuedAt: now })
      .where(and(eq(jobMatches.userId, userId), inArray(jobMatches.applicationId, result.queued.map((q) => q.applicationId))));
  }
  return result.queued;
}
