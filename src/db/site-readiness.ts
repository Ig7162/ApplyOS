/**
 * The site track record's rows and which queued jobs it holds (domain/site-readiness.ts). Owner-scoped. Rows hold
 * hosts and codes only.
 */
import { and, eq, gt, inArray, lt } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, formXrays, siteOutcomes } from "@/db/schema";
import {
  FILLER_GENERATION,
  jobVerdict,
  RETRY_REASON,
  SITE_OUTCOME_RETENTION_DAYS,
  siteKeys,
  siteVerdict,
  type OutcomeCode,
  type OutcomeRow,
  type SiteOutcome,
} from "@/domain/site-readiness";

const retainedSince = (now: Date) => new Date(now.getTime() - SITE_OUTCOME_RETENTION_DAYS * 24 * 60 * 60_000);

export async function recordSiteOutcome(
  db: Db,
  a: { userId: string; applicationId: string; attempt: number; url: string; outcome: SiteOutcome; code: OutcomeCode },
  now = new Date(),
): Promise<void> {
  const { family, board } = siteKeys(a.url);
  const set = { family, board, outcome: a.outcome, code: a.code, generation: FILLER_GENERATION, at: now };
  await db
    .insert(siteOutcomes)
    .values({ userId: a.userId, applicationId: a.applicationId, attempt: a.attempt, ...set })
    .onConflictDoUpdate({ target: [siteOutcomes.applicationId, siteOutcomes.attempt], set });
}

export async function listSiteOutcomes(db: Db, userId: string, now = new Date()): Promise<OutcomeRow[]> {
  return db
    .select({
      applicationId: siteOutcomes.applicationId, family: siteOutcomes.family, board: siteOutcomes.board,
      outcome: siteOutcomes.outcome, generation: siteOutcomes.generation, at: siteOutcomes.at,
    })
    .from(siteOutcomes)
    .where(and(eq(siteOutcomes.userId, userId), gt(siteOutcomes.at, retainedSince(now))));
}

export async function deleteOldSiteOutcomes(db: Db, now = new Date()): Promise<void> {
  await db.delete(siteOutcomes).where(lt(siteOutcomes.at, retainedSince(now)));
}

/** For automatic queueing: whether the user's history says a job at this link would not be finished. */
export async function notReadyCheck(db: Db, userId: string, now = new Date()): Promise<(url: string) => boolean> {
  const rows = await listSiteOutcomes(db, userId, now);
  return (url) => siteVerdict(url, rows, now).verdict === "not_ready";
}

/**
 * The user's queued jobs that are not started, each with why. Only new ordinary ones: never "Do it now", a retry, a
 * returned or reopened one, or one the user said to run anyway. A site being retried lets one job through at a time.
 */
export async function heldForReadiness(
  db: Db,
  userId: string,
  opts: { ids?: readonly string[]; now?: Date; generation?: number } = {},
): Promise<Map<string, string>> {
  const now = opts.now ?? new Date();
  const generation = opts.generation ?? FILLER_GENERATION;
  const held = new Map<string, string>();
  const rows = await db
    .select({
      id: applications.id, url: applications.jobUrl, status: applications.status, attemptCount: applications.attemptCount,
      startedAt: applications.startedAt, fastLane: applications.fastLane, runAnyway: applications.runAnyway,
      overnightHold: applications.overnightHold, night: applications.overnightNight, createdAt: applications.createdAt,
    })
    .from(applications)
    .where(and(eq(applications.userId, userId), inArray(applications.status, ["QUEUED", "RUNNING", "AWAITING_HUMAN"])));
  const candidates = rows.filter((r) => r.status === "QUEUED" && r.attemptCount === 0 && r.startedAt === null && !r.fastLane && !r.runAnyway);
  const wanted = opts.ids ? candidates.filter((r) => opts.ids!.includes(r.id)) : candidates;
  if (wanted.length === 0) return held;

  const outcomes = await listSiteOutcomes(db, userId, now);
  const reads = await db
    .select({ id: formXrays.applicationId, coverage: formXrays.coverage, code: formXrays.code, generation: formXrays.generation, at: formXrays.requestedAt })
    .from(formXrays)
    .where(and(eq(formXrays.userId, userId), inArray(formXrays.applicationId, candidates.map((c) => c.id))));
  const verdicts = new Map(candidates.map((c) => [c.id, jobVerdict(c.url, outcomes, reads.find((r) => r.id === c.id) ?? null, now, generation)]));
  const live = rows.filter((r) => r.status !== "QUEUED").map((r) => siteKeys(r.url));
  // Held for a night that has not released it yet: it goes last.
  const waitsForNight = (c: (typeof rows)[number]) => Number(c.overnightHold && c.night === null);

  for (const app of wanted) {
    const v = verdicts.get(app.id)!;
    if (v.verdict === "not_ready") held.set(app.id, v.reason!);
    else if (v.retry) {
      const [first] = candidates
        .filter((c) => verdicts.get(c.id)!.retry && verdicts.get(c.id)!.key === v.key)
        .sort((a, b) => waitsForNight(a) - waitsForNight(b) || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
      if (first?.id !== app.id || live.some((k) => k.board === v.key || k.family === v.key)) held.set(app.id, RETRY_REASON);
    }
  }
  return held;
}

/** "Run anyway": lifts the hold for this one application. False when it is not this user's queued one. */
export async function markRunAnyway(db: Db, userId: string, applicationId: string): Promise<boolean> {
  const done = await db
    .update(applications)
    .set({ runAnyway: true })
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId), eq(applications.status, "QUEUED")))
    .returning({ id: applications.id });
  return done.length > 0;
}
