import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql, notInArray } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getCompanyCap, recentCompanies } from "@/db/company-cap";
import { companyAllowance } from "@/domain/company-cap";
import { notReadyCheck } from "@/db/site-readiness";
import { createApplication } from "@/db/applications";
import { getJobSearches, listSearches, saveSearch } from "@/db/job-searches";
import { withRunSlot } from "@/db/run-quota";
import {
  candidateProfiles,
  jobMatches,
  jobPostings,
  jobSearches,
  jobSources,
  resumeFacts,
  startupCompanies,
  type JobMatchStatus,
  type JobSourceAts,
} from "@/db/schema";
import {
  applicationPreferencesSchema,
  commonAnswersSchema,
  jobCriteriaSchema,
  resumeDataSchema,
  type JobCriteria,
} from "@/db/types";
import { experienceMonths, matchPosting, type FitProfile } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { resumeFactsSchema } from "@/domain/resume-facts";
import type { StartupTag } from "@/domain/startups";
import { parseSourceInput, STARTER_SOURCES } from "@/domain/job-sources";
import type { FetchErrorCode, NormalizedPosting } from "@/lib/ats-fetchers";

/** Stop adding sources beyond this: every source is fetched on a schedule. */
export const MAX_JOB_SOURCES = 400;
/** A source that fails this many syncs in a row is switched off until someone re-enables it. */
export const MAX_CONSECUTIVE_FAILURES = 5;

/* --------------------------------- sources -------------------------------- */

/** Every source that is one company's job board (not the SimplifyJobs list). */
export const companyBoards = notInArray(jobSources.ats, ["SIMPLIFY", "THEIRSTACK", "GITHUB"]);

/** The posting's own company (list postings), else the board's name. */
export const companySql = sql<string>`coalesce(${jobPostings.company}, ${jobSources.label})`;

/** Sources that count against MAX_JOB_SOURCES: everything except the ones startup discovery created. */
export async function countJobSources(db: Db): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(jobSources).where(and(eq(jobSources.startup, false), companyBoards));
  return row?.n ?? 0;
}

/** One-time seed: only runs while the table is empty, so later syncs do not redo ~60 upserts or resurrect removed rows. */
export async function ensureStarterSources(db: Db): Promise<void> {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(jobSources).where(companyBoards);
  if ((n ?? 0) > 0) return;
  await db
    .insert(jobSources)
    .values(STARTER_SOURCES.map((s) => ({ ats: s.ats, slug: s.slug, label: s.label })))
    .onConflictDoNothing({ target: [jobSources.ats, jobSources.slug] });
}

export type AddSourceResult =
  | { kind: "created"; label: string }
  | { kind: "exists"; label: string }
  | { kind: "invalid"; error: string }
  | { kind: "limit" };

export async function addJobSource(db: Db, input: string): Promise<AddSourceResult> {
  const parsed = parseSourceInput(input);
  if (!parsed.ok) return { kind: "invalid", error: parsed.error };
  const { ats, slug } = parsed.source;

  const [existing] = await db
    .select({ label: jobSources.label, enabled: jobSources.enabled })
    .from(jobSources)
    .where(and(eq(jobSources.ats, ats), eq(jobSources.slug, slug)))
    .limit(1);
  if (existing) {
    // Adding it again is how a user switches a failed source back on.
    await db
      .update(jobSources)
      .set({ enabled: true, consecutiveFailures: 0, lastErrorCode: null, lastSyncedAt: null })
      .where(and(eq(jobSources.ats, ats), eq(jobSources.slug, slug)));
    return { kind: "exists", label: existing.label };
  }
  if ((await countJobSources(db)) >= MAX_JOB_SOURCES) return { kind: "limit" };

  const label = slug.split("/")[0] ?? slug;
  await db.insert(jobSources).values({ ats, slug, label }).onConflictDoNothing({ target: [jobSources.ats, jobSources.slug] });
  return { kind: "created", label };
}

export interface SourceSummary {
  total: number;
  enabled: number;
  failing: number;
  lastSyncedAt: Date | null;
  openJobs: number;
}

export async function summarizeSources(db: Db): Promise<SourceSummary> {
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      enabled: sql<number>`count(*) filter (where ${jobSources.enabled})::int`,
      failing: sql<number>`count(*) filter (where ${jobSources.lastErrorCode} is not null)::int`,
      lastSyncedAt: sql<Date | null>`max(${jobSources.lastSyncedAt})`,
      openJobs: sql<number>`coalesce(sum(${jobSources.openJobCount}), 0)::int`,
    })
    .from(jobSources)
    .where(companyBoards);
  return {
    total: row?.total ?? 0,
    enabled: row?.enabled ?? 0,
    failing: row?.failing ?? 0,
    lastSyncedAt: row?.lastSyncedAt ? new Date(row.lastSyncedAt) : null,
    openJobs: row?.openJobs ?? 0,
  };
}

export interface DueSource {
  id: string;
  ats: JobSourceAts;
  slug: string;
}

/** Enabled sources not synced within `minAgeMs`, never-synced first. */
export async function listDueSources(db: Db, now: Date, minAgeMs: number, limit: number): Promise<DueSource[]> {
  const cutoff = new Date(now.getTime() - minAgeMs);
  return db
    .select({ id: jobSources.id, ats: jobSources.ats, slug: jobSources.slug })
    .from(jobSources)
    .where(and(companyBoards, eq(jobSources.enabled, true), or(isNull(jobSources.lastSyncedAt), lt(jobSources.lastSyncedAt, cutoff))))
    .orderBy(sql`${jobSources.lastSyncedAt} asc nulls first`)
    .limit(limit);
}

/* -------------------------------- postings -------------------------------- */

const UPSERT_BATCH = 400;

export async function upsertPostings(db: Db, sourceId: string, postings: readonly NormalizedPosting[], seenAt: Date): Promise<void> {
  for (let i = 0; i < postings.length; i += UPSERT_BATCH) {
    const chunk = postings.slice(i, i + UPSERT_BATCH);
    await db
      .insert(jobPostings)
      .values(
        chunk.map((p) => ({
          sourceId,
          externalId: p.externalId,
          title: p.title,
          location: p.location,
          country: p.country,
          remote: p.remote,
          url: p.url,
          urlNormalized: p.urlNormalized,
          minYears: p.minYears,
          signals: p.signals ? jobSignalsSchema.parse(p.signals) : null,
          postedAt: p.postedAt,
          atsUpdatedAt: p.atsUpdatedAt ?? null,
          firstSeenAt: seenAt,
          lastSeenAt: seenAt,
        })),
      )
      .onConflictDoUpdate({
        target: [jobPostings.sourceId, jobPostings.externalId],
        set: {
          title: sql`excluded.title`,
          location: sql`excluded.location`,
          country: sql`excluded.country`,
          remote: sql`excluded.remote`,
          url: sql`excluded.url`,
          urlNormalized: sql`excluded.url_normalized`,
          minYears: sql`excluded.min_years`,
          signals: sql`excluded.signals`,
          postedAt: sql`excluded.posted_at`,
          atsUpdatedAt: sql`excluded.ats_updated_at`,
          lastSeenAt: sql`excluded.last_seen_at`,
          closedAt: sql`null`,
        },
      });
  }
}

/** After a COMPLETE list was read: anything not seen in it is closed. */
export async function closeUnseenPostings(db: Db, sourceId: string, seenAt: Date): Promise<void> {
  await db
    .update(jobPostings)
    .set({ closedAt: seenAt })
    .where(and(eq(jobPostings.sourceId, sourceId), isNull(jobPostings.closedAt), lt(jobPostings.lastSeenAt, seenAt)));
}

/**
 * Closes every open posting last seen before `cutoff`. Covers what closeUnseenPostings cannot: Workday lists are
 * never complete, and a source that stopped syncing (switched off, deleted board) never reports its postings gone.
 * Returns how many were closed.
 */
export async function closeStalePostings(db: Db, cutoff: Date, closedAt: Date): Promise<number> {
  const rows = await db
    .update(jobPostings)
    .set({ closedAt })
    .where(and(isNull(jobPostings.closedAt), lt(jobPostings.lastSeenAt, cutoff)))
    .returning({ id: jobPostings.id });
  return rows.length;
}

export async function recordSourceSuccess(db: Db, sourceId: string, now: Date): Promise<void> {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobPostings)
    .where(and(eq(jobPostings.sourceId, sourceId), isNull(jobPostings.closedAt)));
  await db
    .update(jobSources)
    .set({ lastSyncedAt: now, lastErrorCode: null, consecutiveFailures: 0, openJobCount: n ?? 0 })
    .where(eq(jobSources.id, sourceId));
}

export async function recordSourceFailure(db: Db, sourceId: string, code: FetchErrorCode, now: Date): Promise<void> {
  await db
    .update(jobSources)
    .set({
      lastSyncedAt: now,
      lastErrorCode: code,
      consecutiveFailures: sql`${jobSources.consecutiveFailures} + 1`,
      enabled: sql`case when ${jobSources.consecutiveFailures} + 1 >= ${MAX_CONSECUTIVE_FAILURES} then false else ${jobSources.enabled} end`,
    })
    .where(eq(jobSources.id, sourceId));
}

/* -------------------------------- criteria -------------------------------- */

/** The first saved search. Matching uses them all: getJobSearches. */
export async function getJobCriteria(db: Db, userId: string): Promise<JobCriteria> {
  return (await getJobSearches(db, userId))[0]!;
}

/** Changes the first saved search, or saves the first one. */
export async function saveJobCriteria(db: Db, userId: string, raw: unknown): Promise<JobCriteria> {
  const criteria = jobCriteriaSchema.parse(raw);
  const [first] = await listSearches(db, userId);
  await saveSearch(db, userId, { id: first?.id, name: first?.name ?? "My search", criteria });
  return criteria;
}

export async function listUsersWithSearch(db: Db): Promise<string[]> {
  const rows = await db.selectDistinct({ userId: jobSearches.userId }).from(jobSearches);
  return rows.map((r) => r.userId);
}

/* --------------------------------- matches -------------------------------- */

export interface MatchRunReport {
  considered: number;
  matched: number;
  added: number;
  removed: number;
}

/**
 * Apply the user's search to every open posting. New fits become NEW matches, scores of untouched matches refresh, and
 * NEW matches that no longer fit (or whose posting closed) are removed. Anything the user acted on is left alone.
 */
export async function runMatchingForUser(db: Db, userId: string, now: Date): Promise<MatchRunReport> {
  const searches = await getJobSearches(db, userId);
  const postings = await db
    .select({
      id: jobPostings.id,
      title: jobPostings.title,
      location: jobPostings.location,
      country: jobPostings.country,
      remote: jobPostings.remote,
      minYears: jobPostings.minYears,
      postedAt: jobPostings.postedAt,
    })
    .from(jobPostings)
    .where(isNull(jobPostings.closedAt));

  const fits = new Map<string, number>();
  for (const p of postings) {
    for (const criteria of searches) {
      const r = matchPosting(p, criteria, now);
      if (r.ok && r.score > (fits.get(p.id) ?? -1)) fits.set(p.id, r.score);
    }
  }

  const existing = await db
    .select({ id: jobMatches.id, postingId: jobMatches.postingId, status: jobMatches.status, score: jobMatches.score })
    .from(jobMatches)
    .where(eq(jobMatches.userId, userId));
  const have = new Map(existing.map((m) => [m.postingId, m]));

  const toInsert = [...fits].filter(([postingId]) => !have.has(postingId)).map(([postingId, score]) => ({ userId, postingId, score }));
  for (let i = 0; i < toInsert.length; i += 500) {
    await db.insert(jobMatches).values(toInsert.slice(i, i + 500)).onConflictDoNothing({ target: [jobMatches.userId, jobMatches.postingId] });
  }

  const staleIds = existing.filter((m) => m.status === "NEW" && !fits.has(m.postingId)).map((m) => m.id);
  for (let i = 0; i < staleIds.length; i += 500) {
    await db.delete(jobMatches).where(and(eq(jobMatches.userId, userId), eq(jobMatches.status, "NEW"), inArray(jobMatches.id, staleIds.slice(i, i + 500))));
  }

  for (const m of existing) {
    const score = fits.get(m.postingId);
    if (score !== undefined && score !== m.score && (m.status === "NEW" || m.status === "SAVED")) {
      await db.update(jobMatches).set({ score }).where(and(eq(jobMatches.id, m.id), eq(jobMatches.userId, userId)));
    }
  }
  return { considered: postings.length, matched: fits.size, added: toInsert.length, removed: staleIds.length };
}

export interface MatchRow {
  matchId: string;
  status: JobMatchStatus;
  score: number;
  company: string;
  title: string;
  location: string;
  url: string;
  minYears: number | null;
  postedAt: Date | null;
  atsUpdatedAt: Date | null;
  firstSeenAt: Date;
  seenAt: Date | null;
  autoQueuedAt: Date | null;
  firstHourQueuedAt: Date | null;
  ats: JobSourceAts;
  country: string | null;
  remote: boolean | null;
  /** Raw column; parse with jobSignalsSchema. */
  signals: unknown;
  /** Set when the role's company is on a startup list; see startupTag (domain/startups.ts). */
  startup: StartupTag | null;
  /** "simplify" when the role is on the SimplifyJobs new-grad list. */
  source: "simplify" | null;
  /** Other GitHub lists naming the role (domain/github-lists.ts). */
  lists: string[];
  /** True when TheirStack reported the role. */
  theirStack: boolean;
}

/** The earliest of the board's own times and when ApplyOS first saw it (LEAST skips nulls). See domain/freshness.ts. */
export const freshnessSql = sql`least(${jobPostings.postedAt}, ${jobPostings.atsUpdatedAt}, ${jobPostings.firstSeenAt})`;

/** Open, undecided matches first by score (or newest first). `freshSince` drops older postings. Owner-scoped. */
export async function listJobMatches(
  db: Db,
  userId: string,
  statuses: readonly JobMatchStatus[] = ["NEW", "SAVED"],
  limit = 200,
  options: { freshSince?: Date; newestFirst?: boolean; startupOnly?: boolean; matchId?: string } = {},
): Promise<MatchRow[]> {
  const rows = await db
    .select({
      startupSource: startupCompanies.source,
      batch: startupCompanies.batch,
      stage: startupCompanies.stage,
      teamSize: startupCompanies.teamSize,
      industries: startupCompanies.industries,
      websiteHost: startupCompanies.websiteHost,
      matchId: jobMatches.id,
      status: jobMatches.status,
      score: jobMatches.score,
      company: companySql,
      title: jobPostings.title,
      location: jobPostings.location,
      url: jobPostings.url,
      minYears: jobPostings.minYears,
      postedAt: jobPostings.postedAt,
      atsUpdatedAt: jobPostings.atsUpdatedAt,
      firstSeenAt: jobPostings.firstSeenAt,
      seenAt: jobMatches.seenAt,
      autoQueuedAt: jobMatches.autoQueuedAt,
      firstHourQueuedAt: jobMatches.firstHourQueuedAt,
      ats: jobSources.ats,
      country: jobPostings.country,
      remote: jobPostings.remote,
      signals: jobPostings.signals,
      simplifyListedAt: jobPostings.simplifyListedAt,
      theirstackListedAt: jobPostings.theirstackListedAt,
      lists: jobPostings.githubLists,
    })
    .from(jobMatches)
    .innerJoin(jobPostings, eq(jobPostings.id, jobMatches.postingId))
    .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
    .leftJoin(startupCompanies, eq(startupCompanies.sourceId, jobSources.id))
    .where(and(eq(jobMatches.userId, userId), inArray(jobMatches.status, [...statuses]), isNull(jobPostings.closedAt),
      options.startupOnly ? isNotNull(startupCompanies.id) : undefined,
      options.matchId ? eq(jobMatches.id, options.matchId) : undefined,
      options.freshSince ? sql`${freshnessSql} >= ${options.freshSince.toISOString()}::timestamptz` : undefined))
    .orderBy(...(options.newestFirst ? [sql`${freshnessSql} desc`, asc(jobMatches.id)] : [desc(jobMatches.score), sql`${jobPostings.postedAt} desc nulls last`, asc(jobMatches.id)]))
    .limit(limit);
  return rows.map(({ startupSource, batch, stage, teamSize, industries, websiteHost, simplifyListedAt, theirstackListedAt, ...row }) => ({
    ...row,
    source: simplifyListedAt ? ("simplify" as const) : null,
    theirStack: theirstackListedAt !== null,
    startup: startupSource === null ? null : { source: startupSource, batch, stage, teamSize, industries: industries ?? [], websiteHost },
  }));
}

/** NEW/SAVED/DISMISSED only; queuing goes through queueJobMatches. Returns how many rows changed. */
export async function setMatchStatus(db: Db, userId: string, matchIds: readonly string[], status: "SAVED" | "DISMISSED" | "NEW"): Promise<number> {
  if (matchIds.length === 0) return 0;
  const rows = await db
    .update(jobMatches)
    .set({ status })
    .where(and(eq(jobMatches.userId, userId), inArray(jobMatches.id, [...matchIds]), inArray(jobMatches.status, ["NEW", "SAVED", "DISMISSED"])))
    .returning({ id: jobMatches.id });
  return rows.length;
}

export interface QueuedFromMatch {
  applicationId: string;
  attemptCount: number;
  created: boolean;
}

export interface QueueMatchesResult {
  queued: QueuedFromMatch[];
  skipped: number;
  /** Selected roles left out because the daily run cap was reached. */
  capped: number;
  /** Left out by the per-company cap on automatic queueing. */
  companyCapped: number;
  noProfile: boolean;
}

/**
 * Turn ticked matches into queued applications (same path as pasting a link), in the order ticked. Each new run takes
 * one slot of the user's daily cap; duplicates and refused links take none. Never submits anything.
 */
export async function queueJobMatches(
  db: Db,
  userId: string,
  matchIds: readonly string[],
  now = new Date(),
  opts: { fastLane?: boolean; overnightHold?: boolean; openOnly?: boolean; skipNotReady?: boolean; companyCap?: boolean } = {},
): Promise<QueueMatchesResult> {
  const result: QueueMatchesResult = { queued: [], skipped: 0, capped: 0, companyCapped: 0, noProfile: false };
  if (matchIds.length === 0) return result;

  const found = await db
    .select({ matchId: jobMatches.id, company: companySql, title: jobPostings.title, url: jobPostings.url })
    .from(jobMatches)
    .innerJoin(jobPostings, eq(jobPostings.id, jobMatches.postingId))
    .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
    .where(and(eq(jobMatches.userId, userId), inArray(jobMatches.id, [...matchIds]), inArray(jobMatches.status, ["NEW", "SAVED"]),
      opts.openOnly ? isNull(jobPostings.closedAt) : undefined));
  const byId = new Map(found.map((r) => [r.matchId, r]));
  const rows = [...new Set(matchIds)].flatMap((id) => byId.get(id) ?? []);
  result.skipped = matchIds.length - rows.length;
  // Automatic callers never fill the queue with jobs that would not be started.
  const notReady = opts.skipNotReady ? await notReadyCheck(db, userId, now).catch(() => null) : null;

  const allowance = opts.companyCap ? companyAllowance(await recentCompanies(db, userId, now), await getCompanyCap(db, userId)) : null;

  for (const row of rows) {
    if (allowance && !allowance.take(row.company)) {
      result.companyCapped += 1;
      continue;
    }
    if (notReady?.(row.url)) {
      result.skipped += 1;
      continue;
    }
    const r = await withRunSlot(
      db,
      userId,
      now,
      () => createApplication(db, userId, { jobUrl: row.url, company: row.company.slice(0, 200), role: row.title.slice(0, 200) }, opts),
      (created) => created.kind === "created",
    );
    if (!r.allowed) {
      result.capped += 1;
      continue;
    }
    const app = r.value;
    if (app.kind === "no_profile") return { ...result, noProfile: true };
    if (app.kind === "invalid") {
      result.skipped += 1;
      continue;
    }
    await db.update(jobMatches).set({ status: "QUEUED", applicationId: app.id }).where(and(eq(jobMatches.id, row.matchId), eq(jobMatches.userId, userId)));
    if (app.kind === "created") {
      result.queued.push({ applicationId: app.id, attemptCount: app.attemptCount, created: true });
      allowance?.add(row.company);
    } else result.skipped += 1;
  }
  return result;
}

/** What the fit score needs from the default profile. Explicit columns: EEO answers are never read. */
export async function getFitProfile(db: Db, userId: string, now: Date): Promise<FitProfile> {
  const [row] = await db
    .select({ resume: candidateProfiles.resumeData, preferences: candidateProfiles.preferences, common: candidateProfiles.commonAnswers, facts: resumeFacts.data })
    .from(candidateProfiles)
    .leftJoin(resumeFacts, and(eq(resumeFacts.candidateProfileId, candidateProfiles.id), eq(resumeFacts.userId, userId)))
    .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
    .limit(1);
  const resume = resumeDataSchema.safeParse(row?.resume);
  const preferences = applicationPreferencesSchema.safeParse(row?.preferences);
  const common = commonAnswersSchema.safeParse(row?.common);
  const facts = resumeFactsSchema.safeParse(row?.facts);
  // Projects in "Facts for tailored resumes" (including finished skill plans) count as the user's skills too.
  const projectTech = facts.success ? facts.data.projects.flatMap((p) => p.technologies) : [];
  const prefs = preferences.success ? preferences.data : null;
  const answers = common.success ? common.data : null;
  return {
    experienceMonths: resume.success ? experienceMonths(resume.data.work, now) : 0,
    skills: resume.success ? [...resume.data.skills.flatMap((s) => [s.name, ...s.keywords]), ...projectTech] : [],
    needsSponsorship: prefs?.requiresSponsorship === true || answers?.needsSponsorshipNow === true || answers?.needsSponsorshipFuture === true,
    willingToRelocate: prefs?.willingToRelocate === true,
    openToAnyLocation: answers?.openToAnyLocation === true,
  };
}
