/** Loads what domain/handoff-killer.ts needs. Scoped by `userId` throughout; never selects the EEO column. */
import { desc, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { listCorrections } from "@/db/corrections";
import { listLearnedAnswers } from "@/db/learned-answers";
import { loadSetupInput } from "@/db/setup-answers";
import { listPastReports, REPORT_RETENTION_DAYS } from "@/db/run-reports";
import { candidateProfiles } from "@/db/schema";
import { applicationPreferencesSchema, commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { findCorrection } from "@/domain/corrections";
import { topQuestions, type TopQuestion } from "@/domain/handoff-killer";
import type { EeoKeyring } from "@/lib/eeo-crypto";

export async function loadTopQuestions(
  db: Db,
  userId: string,
  keyring: EeoKeyring | null,
  { days = REPORT_RETENTION_DAYS, now = new Date() }: { days?: number; now?: Date } = {},
): Promise<TopQuestion[]> {
  const since = new Date(now.getTime() - days * 24 * 60 * 60_000);
  const history = await listPastReports(db, userId, keyring, () => true, since);
  if (history.length === 0) return [];
  const [profile] = await db
    .select({ resumeData: candidateProfiles.resumeData, preferences: candidateProfiles.preferences, commonAnswers: candidateProfiles.commonAnswers })
    .from(candidateProfiles)
    .where(eq(candidateProfiles.userId, userId))
    .orderBy(desc(candidateProfiles.isDefault))
    .limit(1);
  const resume = resumeDataSchema.safeParse(profile?.resumeData);
  const setup = await loadSetupInput(db, userId, keyring);
  const answers = resume.success
    ? buildCandidateAnswers(
        resume.data,
        applicationPreferencesSchema.safeParse(profile?.preferences).data ?? {},
        commonAnswersSchema.safeParse(profile?.commonAnswers).data,
        setup,
      )
    : null;
  const top = topQuestions({ history, learned: await listLearnedAnswers(db, userId), answers });
  // A corrected question is answered by its correction: an answer saved here would never be used.
  const corrections = await listCorrections(db, userId, keyring);
  return top.filter((q) => !("kind" in q) || !findCorrection(q, corrections));
}
