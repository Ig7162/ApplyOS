import { asc, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, applicationTailoring, referralAsks, runReports, runSteps, userSettings } from "@/db/schema";
import {
  computeAnalytics,
  DEFAULT_TIME_ASSUMPTIONS,
  shareableSummary,
  timeAssumptionsSchema,
  type Analytics,
  type AnalyticsApplication,
  type AnalyticsStep,
  type Period,
  type ShareableSummary,
  type TimeAssumptions,
} from "@/domain/analytics";
import { listOutcomes } from "@/db/outcomes";
import type { OutcomeStage } from "@/domain/outcomes";
import { reportCountsSchema } from "@/domain/fill-report";
import { detectAts } from "@/domain/job-url";

/** Owner-scoped reads for domain/analytics.ts. Every query here filters by the user. */

export async function getTimeAssumptions(db: Db, userId: string): Promise<TimeAssumptions> {
  const [row] = await db
    .select({ secondsPerField: userSettings.manualSecondsPerField, overheadSeconds: userSettings.manualOverheadSeconds })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return row ?? { ...DEFAULT_TIME_ASSUMPTIONS };
}

export async function saveTimeAssumptions(db: Db, userId: string, raw: unknown): Promise<TimeAssumptions> {
  const a = timeAssumptionsSchema.parse(raw);
  const set = { manualSecondsPerField: a.secondsPerField, manualOverheadSeconds: a.overheadSeconds };
  await db.insert(userSettings).values({ userId, ...set }).onConflictDoUpdate({ target: userSettings.userId, set: { ...set, updatedAt: new Date() } });
  return a;
}

const TAILORED = new Set(["TAILORED", "SWAPPED", "SWAP_WAITING"]);

function atsOf(jobUrl: string, stored: string | null): string {
  return (URL.canParse(jobUrl) ? detectAts(new URL(jobUrl)) : null) ?? stored ?? "other";
}

async function load(db: Db, userId: string): Promise<AnalyticsApplication[]> {
  const [apps, steps, reports, tailoring] = await Promise.all([
    db
      .select({
        id: applications.id, company: applications.company, jobUrl: applications.jobUrl, atsProvider: applications.atsProvider,
        status: applications.status, startedAt: applications.startedAt, submittedAt: applications.submittedAt,
      })
      .from(applications)
      .where(eq(applications.userId, userId)),
    db
      .select({ applicationId: runSteps.applicationId, attempt: runSteps.attempt, kind: runSteps.kind, at: runSteps.at, counts: runSteps.counts, acted: runSteps.acted })
      .from(runSteps)
      .where(eq(runSteps.userId, userId))
      .orderBy(asc(runSteps.attempt), asc(runSteps.seq)),
    db
      .select({ applicationId: runReports.applicationId, counts: runReports.counts })
      .from(runReports)
      .where(eq(runReports.userId, userId))
      .orderBy(asc(runReports.attempt)),
    db
      .select({ applicationId: applicationTailoring.applicationId, resumeUsed: applicationTailoring.resumeUsed })
      .from(applicationTailoring)
      .where(eq(applicationTailoring.userId, userId)),
  ]);

  const attempts = new Map<string, Map<number, AnalyticsStep[]>>();
  for (const s of steps) {
    const byAttempt = attempts.get(s.applicationId) ?? new Map<number, AnalyticsStep[]>();
    attempts.set(s.applicationId, byAttempt);
    const list = byAttempt.get(s.attempt) ?? [];
    byAttempt.set(s.attempt, list);
    list.push({ kind: s.kind, at: s.at, counts: s.counts, acted: s.acted });
  }
  // Ordered by attempt, so the newest one wins.
  const counts = new Map(
    reports.flatMap((r) => {
      const parsed = reportCountsSchema.safeParse(r.counts);
      return parsed.success ? [[r.applicationId, parsed.data] as const] : [];
    }),
  );
  const resumes = new Map(tailoring.map((t) => [t.applicationId, t.resumeUsed]));

  return apps.map((a) => ({
    company: a.company,
    ats: atsOf(a.jobUrl, a.atsProvider),
    status: a.status,
    startedAt: a.startedAt,
    submittedAt: a.submittedAt,
    resume: TAILORED.has(resumes.get(a.id) ?? "") ? "tailored" : "default",
    attempts: [...(attempts.get(a.id)?.values() ?? [])],
    reportCounts: counts.get(a.id) ?? null,
  }));
}

export interface ReferralOutcomes {
  sent: number;
  replied: number;
  referred: number;
}

export interface ApplicationOutcomeCounts {
  /** Heard back positively: a reply, interview or offer. A rejection is counted on its own. */
  replied: number;
  interviews: number;
  offers: number;
  rejected: number;
}

async function applicationOutcomeCounts(db: Db, userId: string, period: Period): Promise<ApplicationOutcomeCounts> {
  const [rows, apps] = await Promise.all([
    listOutcomes(db, userId),
    db.select({ id: applications.id, startedAt: applications.startedAt }).from(applications).where(eq(applications.userId, userId)),
  ]);
  const inPeriod = apps.filter((a) => a.startedAt !== null && (!period.from || a.startedAt >= period.from) && (!period.to || a.startedAt < period.to));
  const count = (...stages: OutcomeStage[]) => inPeriod.filter((a) => rows.get(a.id)?.some((o) => stages.includes(o.stage))).length;
  return { replied: count("REPLIED", "INTERVIEW", "OFFER"), interviews: count("INTERVIEW"), offers: count("OFFER"), rejected: count("REJECTED") };
}

export type UserAnalytics = Analytics & {
  /** From the statuses the user set on referral asks; absent when none were sent. */
  referrals?: ReferralOutcomes;
  /** Applications in the period with each outcome the user recorded (application_outcomes). */
  outcomes: ApplicationOutcomeCounts;
};

async function referralOutcomes(db: Db, userId: string, period: Period): Promise<ReferralOutcomes | null> {
  const rows = await db.select({ status: referralAsks.status, at: referralAsks.createdAt }).from(referralAsks).where(eq(referralAsks.userId, userId));
  const mine = rows.filter((r) => r.status !== "DRAFT" && (!period.from || r.at >= period.from) && (!period.to || r.at < period.to));
  if (mine.length === 0) return null;
  return {
    sent: mine.length,
    replied: mine.filter((r) => r.status === "REPLIED" || r.status === "REFERRED").length,
    referred: mine.filter((r) => r.status === "REFERRED").length,
  };
}

export async function getAnalytics(db: Db, userId: string, period: Period = {}): Promise<UserAnalytics> {
  const [apps, assumptions, referrals, outcomes] = await Promise.all([
    load(db, userId), getTimeAssumptions(db, userId), referralOutcomes(db, userId, period), applicationOutcomeCounts(db, userId, period),
  ]);
  return { ...computeAnalytics(apps, assumptions, period), outcomes, ...(referrals ? { referrals } : {}) };
}

/** For a public post. No company names unless `includeCompanies` is set for this call. */
export async function getShareableSummary(db: Db, userId: string, opts: Period & { includeCompanies?: boolean } = {}): Promise<ShareableSummary> {
  const [apps, assumptions] = await Promise.all([load(db, userId), getTimeAssumptions(db, userId)]);
  return shareableSummary(apps, assumptions, opts);
}
