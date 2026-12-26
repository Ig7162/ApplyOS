/** Owner-scoped inputs for the mock screening panel. Reads only. Never log any of it. */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getPostingText } from "@/db/ats-mirror";
import { getFitProfile } from "@/db/jobs";
import { getRunReport } from "@/db/run-reports";
import { applications, type ApplicationStatus } from "@/db/schema";
import { getApprovedTailoredId, getTailoredById, getTailorSubject } from "@/db/tailored-resumes";
import { simResumeFromSource, simResumeFromTailored } from "@/domain/job-fit-sim";
import { realPosting } from "@/domain/job-posting";
import { sourceText } from "@/domain/resume-facts";
import { knockouts, screeningAnswers, screeningResume, type ScreeningInputs } from "@/domain/screening-panel";
import type { EeoKeyring } from "@/lib/eeo-crypto";

export interface ScreeningSubject {
  inputs: ScreeningInputs;
  knockouts: string[];
  attempt: number;
  /** Changes whenever the resume that would be read changes. */
  resumeVersion: string;
  status: ApplicationStatus;
  tailored: boolean;
}

/** Null when the application is not this user's or its profile cannot be read. */
export async function getScreeningSubject(db: Db, userId: string, applicationId: string, keyring: EeoKeyring | null, now = new Date()): Promise<ScreeningSubject | null> {
  const [app] = await db
    .select({ status: applications.status, attempt: applications.attemptCount })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!app) return null;
  const subject = await getTailorSubject(db, userId, applicationId);
  if (!subject) return null;
  const tailoredId = await getApprovedTailoredId(db, userId, applicationId);
  const [tailored, report, posting, fit] = await Promise.all([
    tailoredId ? getTailoredById(db, userId, tailoredId) : null,
    getRunReport(db, userId, applicationId, keyring),
    getPostingText(db, userId, applicationId),
    getFitProfile(db, userId, now),
  ]);
  const name = subject.source.basics.fullName;
  const resume = screeningResume(tailored ? simResumeFromTailored(name, tailored.content) : simResumeFromSource(subject.source));
  const view = report?.readable ? report.view : null;
  const answers = screeningAnswers(view ? [...view.needsYou, ...view.ai, ...view.filled, ...view.skipped] : []);
  const inputs: ScreeningInputs = {
    company: subject.company,
    role: subject.role,
    posting: realPosting(posting, subject.company),
    resume,
    answers,
    profileText: sourceText(subject.source),
  };
  const resumeVersion = tailored
    ? `t-${tailored.id}-${tailored.updatedAt.getTime()}`
    : `p-${createHash("sha256").update(JSON.stringify([resume, inputs.profileText])).digest("hex").slice(0, 16)}`;
  return {
    inputs,
    knockouts: knockouts({ posting: inputs.posting, answers, needsSponsorship: fit.needsSponsorship, experienceMonths: fit.experienceMonths }),
    attempt: app.attempt,
    resumeVersion,
    status: app.status,
    tailored: tailored !== null,
  };
}
