/** Loads what domain/question-forecast.ts needs. Scoped by `userId` throughout. */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { listCorrections } from "@/db/corrections";
import { listLearnedAnswers } from "@/db/learned-answers";
import { findCorrection } from "@/domain/corrections";
import { loadSetupInput } from "@/db/setup-answers";
import { getRunReport, listPastReports } from "@/db/run-reports";
import { applications, candidateProfiles } from "@/db/schema";
import { applicationPreferencesSchema, commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers, type SetupInput } from "@/domain/candidate-answers";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { ForecastMemo, forecastQuestions, siteMatch, type ForecastQuestion } from "@/domain/question-forecast";
import type { EeoKeyring } from "@/lib/eeo-crypto";

/** Never selects the EEO column. Null when the stored profile does not validate. */
function answersOf(p: { resumeData: unknown; preferences: unknown; commonAnswers: unknown }, setup: SetupInput): CandidateAnswers | null {
  const resume = resumeDataSchema.safeParse(p.resumeData);
  if (!resume.success) return null;
  return buildCandidateAnswers(
    resume.data,
    applicationPreferencesSchema.safeParse(p.preferences).data ?? {},
    commonAnswersSchema.safeParse(p.commonAnswers).data,
    setup,
  );
}

/**
 * The forecast of each listed application that has one. While a run is live, questions already in its report are left
 * out: they are on the form in front of the user.
 */
export async function loadForecasts(db: Db, userId: string, applicationIds: readonly string[], keyring: EeoKeyring | null): Promise<Map<string, ForecastQuestion[]>> {
  const out = new Map<string, ForecastQuestion[]>();
  if (applicationIds.length === 0) return out;
  const targets = await db
    .select({
      id: applications.id, profileId: applications.candidateProfileId, status: applications.status, jobUrl: applications.jobUrl, company: applications.company,
      resumeData: candidateProfiles.resumeData, preferences: candidateProfiles.preferences, commonAnswers: candidateProfiles.commonAnswers,
    })
    .from(applications)
    .innerJoin(candidateProfiles, and(eq(candidateProfiles.id, applications.candidateProfileId), eq(candidateProfiles.userId, applications.userId)))
    .where(and(eq(applications.userId, userId), inArray(applications.id, [...applicationIds])));
  if (targets.length === 0) return out;

  const history = await listPastReports(db, userId, keyring, (url) => targets.some((t) => siteMatch(t.jobUrl, url) !== null));
  if (history.length === 0) return out;
  const learned = await listLearnedAnswers(db, userId);
  const corrections = await listCorrections(db, userId, keyring);
  const setup = await loadSetupInput(db, userId, keyring);

  // One profile and one reading of each label for all the jobs.
  const memo = new ForecastMemo();
  const profiles = new Map<string, CandidateAnswers | null>();
  const profileOf = (t: (typeof targets)[number]) => {
    let answers = profiles.get(t.profileId);
    if (answers === undefined) profiles.set(t.profileId, (answers = answersOf(t, setup)));
    return answers;
  };

  for (const t of targets) {
    const live = t.status === "RUNNING" || t.status === "AWAITING_HUMAN";
    const report = live ? await getRunReport(db, userId, t.id, keyring) : null;
    const view = report?.readable ? report.view : null;
    const onForm = view ? [...view.needsYou, ...view.ai, ...view.filled, ...view.autoAck, ...view.skipped] : [];
    const questions = forecastQuestions({
      target: t, history, learned, memo, answers: profileOf(t),
      exclude: new Set(onForm.map((e) => normalizeLabel(e.label))),
    }).filter((q) => !findCorrection(q, corrections));
    if (questions.length > 0) out.set(t.id, questions);
  }
  return out;
}
