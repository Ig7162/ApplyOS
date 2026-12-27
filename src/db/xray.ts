/**
 * The X-ray's rows and what answers them (domain/xray.ts). Every read for a user is scoped by userId. Rows hold
 * question wording, kinds and option texts only, never an answer.
 */
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getCoverSettings } from "@/db/cover-letters";
import { listCorrections } from "@/db/corrections";
import { listLearnedAnswers } from "@/db/learned-answers";
import { listPastReports } from "@/db/run-reports";
import { jobOrigins, listAppliedCompanies } from "@/db/screening-facts";
import { loadSetupInput } from "@/db/setup-answers";
import { applications, candidateProfiles, formXrays, questionBank, userSettings } from "@/db/schema";
import { applicationPreferencesSchema, commonAnswersSchema, resumeDataSchema, type ResumeData } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { siteOf } from "@/domain/question-bank";
import { FILLER_GENERATION } from "@/domain/site-readiness";
import { siteMatch } from "@/domain/question-forecast";
import {
  cleanQuestion,
  DEFAULT_XRAY_WAIT_MINUTES,
  questionStatus,
  summarize,
  XRAY_RETENTION_DAYS,
  xrayQuestionsSchema,
  xrayWaitSchema,
  type AnswerContext,
  type QuestionStatus,
  type XrayCode,
  type XrayCoverage,
  type XrayQuestion,
  type XraySummary,
} from "@/domain/xray";
import { isEeoEnvelope, type EeoKeyring } from "@/lib/eeo-crypto";

export type XrayRow = typeof formXrays.$inferSelect;

export interface XraySettings {
  enabled: boolean;
  waitMinutes: number;
}

export async function getXraySettings(db: Db, userId: string): Promise<XraySettings> {
  const [row] = await db
    .select({ enabled: userSettings.xrayEnabled, waitMinutes: userSettings.xrayWaitMinutes })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return row ?? { enabled: true, waitMinutes: DEFAULT_XRAY_WAIT_MINUTES };
}

export async function saveXraySettings(db: Db, userId: string, input: { enabled: boolean; waitMinutes: unknown }): Promise<XraySettings> {
  const set = { xrayEnabled: input.enabled, xrayWaitMinutes: xrayWaitSchema.parse(input.waitMinutes) };
  await db
    .insert(userSettings)
    .values({ userId, ...set })
    .onConflictDoUpdate({ target: userSettings.userId, set: { ...set, updatedAt: new Date() } });
  return { enabled: set.xrayEnabled, waitMinutes: set.xrayWaitMinutes };
}

export async function getXray(db: Db, userId: string, applicationId: string): Promise<XrayRow | null> {
  const [row] = await db
    .select()
    .from(formXrays)
    .where(and(eq(formXrays.applicationId, applicationId), eq(formXrays.userId, userId)))
    .limit(1);
  return row ?? null;
}

/** True when this call made the row, so the caller queues the read. */
export async function requestXray(db: Db, userId: string, applicationId: string, now = new Date()): Promise<boolean> {
  const made = await db
    .insert(formXrays)
    .values({ userId, applicationId, requestedAt: now })
    .onConflictDoNothing()
    .returning({ id: formXrays.applicationId });
  return made.length > 0;
}

export async function markXrayLooking(db: Db, applicationId: string, state: "QUEUED" | "LOOKING"): Promise<void> {
  await db
    .update(formXrays)
    .set({ state, updatedAt: new Date() })
    .where(and(eq(formXrays.applicationId, applicationId), inArray(formXrays.state, ["QUEUED", "LOOKING"])));
}

export interface XrayFinding {
  state: "DONE" | "FAILED";
  code: XrayCode | null;
  coverage: XrayCoverage;
  aiOn: boolean;
  questions: readonly XrayQuestion[];
}

export async function finishXray(db: Db, userId: string, applicationId: string, found: XrayFinding, now = new Date()): Promise<void> {
  const { waitMinutes } = await getXraySettings(db, userId);
  await db
    .update(formXrays)
    .set({
      state: found.state, code: found.code, coverage: found.coverage, aiOn: found.aiOn, generation: FILLER_GENERATION,
      questions: xrayQuestionsSchema.parse(found.questions), waitUntil: new Date(now.getTime() + waitMinutes * 60_000), updatedAt: now,
    })
    .where(and(eq(formXrays.applicationId, applicationId), eq(formXrays.userId, userId)));
}

/** "Run anyway", nothing left to ask, or the wait is over. False when there is no such row of this user's. */
export async function releaseXray(db: Db, userId: string, applicationId: string, now = new Date()): Promise<boolean> {
  const done = await db
    .update(formXrays)
    .set({ releasedAt: now, updatedAt: now })
    .where(and(eq(formXrays.applicationId, applicationId), eq(formXrays.userId, userId), isNull(formXrays.releasedAt)))
    .returning({ id: formXrays.applicationId });
  return done.length > 0;
}

export async function deleteOldXrays(db: Db, now = new Date()): Promise<void> {
  await db.delete(formXrays).where(lt(formXrays.createdAt, new Date(now.getTime() - XRAY_RETENTION_DAYS * 24 * 60 * 60_000)));
}

// ---------- what answers them ----------

export interface XrayView {
  applicationId: string;
  company: string;
  role: string;
  jobUrl: string;
  attemptCount: number;
  row: XrayRow;
  questions: Array<{ question: XrayQuestion; status: QuestionStatus }>;
  summary: XraySummary;
}

/** What would answer a question of this user's application now: the fillers' own inputs. Null = no usable profile. */
export async function answerContexts(db: Db, userId: string, keyring: EeoKeyring | null, profileIds: readonly string[]) {
  const learned = await listLearnedAnswers(db, userId);
  const corrections = await listCorrections(db, userId, keyring);
  const cover = await getCoverSettings(db, userId);
  const setup = await loadSetupInput(db, userId, keyring).catch(() => undefined);
  const profiles = await db
    .select({
      id: candidateProfiles.id, resumeData: candidateProfiles.resumeData, preferences: candidateProfiles.preferences,
      commonAnswers: candidateProfiles.commonAnswers, baseResumeKey: candidateProfiles.baseResumeKey, eeoDefaults: candidateProfiles.eeoDefaults,
    })
    .from(candidateProfiles)
    .where(and(eq(candidateProfiles.userId, userId), inArray(candidateProfiles.id, [...new Set(profileIds)])));

  // Read once for every form, not once per form.
  const originOf = await jobOrigins(db, userId).catch(() => undefined);
  const companies = await listAppliedCompanies(db, userId).catch(() => undefined);

  return async (a: { applicationId: string; company: string; profileId: string; aiOn: boolean }): Promise<AnswerContext | null> => {
    const profile = profiles.find((p) => p.id === a.profileId);
    if (!profile) return null;
    const parsed = resumeDataSchema.safeParse(profile.resumeData);
    const basics = resumeDataSchema.shape.basics.safeParse((profile.resumeData as { basics?: unknown }).basics);
    if (!parsed.success && !basics.success) return null;
    const resume: ResumeData = parsed.success
      ? parsed.data
      : { schemaVersion: 1, basics: basics.data!, work: [], education: [], skills: [], certifications: [], projects: [] };
    const common = commonAnswersSchema.safeParse(profile.commonAnswers);
    const prefs = applicationPreferencesSchema.safeParse(profile.preferences);
    const answers = buildCandidateAnswers(resume, prefs.success ? prefs.data : {}, common.success ? common.data : undefined, setup);
    answers.employerName = a.company.trim() || undefined;
    answers.jobOrigin = originOf?.(a.applicationId);
    if (answers.noOutsideApplications && companies) answers.appliedCompanyKeys = new Set(companies.filter((c) => c.id !== a.applicationId).map((c) => c.key));
    return {
      answers, learned, aiOn: a.aiOn, hasResume: profile.baseResumeKey !== null, eeoConsented: isEeoEnvelope(profile.eeoDefaults),
      coverMode: cover.mode, company: a.company, corrections,
    };
  };
}

/**
 * The user's read forms, each question judged against what is saved NOW. Applications without a row are left out.
 * `queuedWaiting` keeps only queued ones still being held; `queuedNew` every queued one that has not run yet.
 */
export async function loadXrayViews(
  db: Db,
  userId: string,
  keyring: EeoKeyring | null,
  filter: { applicationIds?: readonly string[]; queuedWaiting?: boolean; queuedNew?: boolean } = {},
): Promise<XrayView[]> {
  if (filter.applicationIds && filter.applicationIds.length === 0) return [];
  const rows = await db
    .select({
      row: formXrays, company: applications.company, role: applications.role, jobUrl: applications.jobUrl,
      attemptCount: applications.attemptCount, profileId: applications.candidateProfileId,
    })
    .from(formXrays)
    .innerJoin(applications, and(eq(applications.id, formXrays.applicationId), eq(applications.userId, formXrays.userId)))
    .where(
      and(
        eq(formXrays.userId, userId),
        filter.applicationIds ? inArray(formXrays.applicationId, [...filter.applicationIds]) : undefined,
        filter.queuedWaiting ? and(eq(applications.status, "QUEUED"), isNull(formXrays.releasedAt), eq(formXrays.state, "DONE")) : undefined,
        // Read ahead and never run: its questions are still to be answered, held or not.
        filter.queuedNew ? and(eq(applications.status, "QUEUED"), eq(applications.attemptCount, 0), eq(formXrays.state, "DONE")) : undefined,
      ),
    )
    .orderBy(asc(formXrays.requestedAt))
    .limit(200);
  if (rows.length === 0) return [];

  const contextFor = await answerContexts(db, userId, keyring, rows.map((r) => r.profileId));
  const views: XrayView[] = [];
  for (const r of rows) {
    const context = await contextFor({ applicationId: r.row.applicationId, company: r.company, profileId: r.profileId, aiOn: r.row.aiOn });
    if (!context) continue;
    const stored = xrayQuestionsSchema.safeParse(r.row.questions);
    const questions = (stored.success ? stored.data : []).map((question) => ({ question, status: questionStatus(question, context) }));
    views.push({
      applicationId: r.row.applicationId, company: r.company, role: r.role, jobUrl: r.jobUrl, attemptCount: r.attemptCount,
      row: r.row, questions, summary: summarize(questions.map((q) => q.status)),
    });
  }
  return views;
}

/**
 * Releases every waiting application of this user that has nothing left to ask. Returns what to wake. Called after an
 * answer is saved; the run job also checks for itself.
 */
export async function releaseSettled(db: Db, userId: string, keyring: EeoKeyring | null): Promise<Array<{ applicationId: string; attemptCount: number }>> {
  const woken: Array<{ applicationId: string; attemptCount: number }> = [];
  for (const v of await loadXrayViews(db, userId, keyring, { queuedWaiting: true })) {
    if (v.summary.ask > 0) continue;
    if (await releaseXray(db, userId, v.applicationId)) woken.push({ applicationId: v.applicationId, attemptCount: v.attemptCount });
  }
  return woken;
}

// ---------- remembered forms ----------

/**
 * Required questions earlier forms on the same site or board left to the user, and ones the question bank saw on this
 * host. Wording and kinds only.
 */
export async function rememberedQuestions(db: Db, userId: string, applicationId: string, jobUrl: string, keyring: EeoKeyring | null): Promise<XrayQuestion[]> {
  const out: Array<XrayQuestion | null> = [];
  const past = await listPastReports(db, userId, keyring, (url) => siteMatch(jobUrl, url) === "host");
  for (const report of past) {
    if (report.applicationId === applicationId) continue;
    for (const e of report.entries) {
      if (!e.required || e.kind === "password" || e.source === "eeo") continue;
      out.push(cleanQuestion({ label: e.label, kind: e.kind, required: true, options: e.options, page: null, seen: "before" }));
    }
  }
  const site = siteOf(jobUrl);
  // A shared board host serves many companies: only the user's own reports can tell those apart.
  if (site.ats === "other" || site.ats === "workday") {
    const bank = await db
      .select({ label: questionBank.label, kind: questionBank.kind, options: questionBank.options })
      .from(questionBank)
      .where(and(eq(questionBank.userId, userId), eq(questionBank.host, site.host), sql`${questionBank.outcome} <> 'rule'`))
      .limit(100);
    for (const q of bank) out.push(cleanQuestion({ label: q.label, kind: q.kind, required: true, options: q.options, page: null, seen: "before" }));
  }
  const seen = new Set<string>();
  return out.filter((q): q is XrayQuestion => q !== null && !seen.has(q.label) && Boolean(seen.add(q.label)));
}
