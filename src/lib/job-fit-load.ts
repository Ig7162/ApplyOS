/** Owner-scoped inputs for the job-fit simulator. Reads only; nothing is stored or logged. */
import { and, eq } from "drizzle-orm";
import { getPostingText } from "@/db/ats-mirror";
import type { Db } from "@/db/application-transitions";
import { getFitProfile, getJobCriteria } from "@/db/jobs";
import { applications } from "@/db/schema";
import { getApprovedTailoredId, getLatestTailored, getProfileFacts, getTailoredById } from "@/db/tailored-resumes";
import { simResumeFromSource, simResumeFromTailored, simulateFit, type FitSim, type Fix, type SimResume } from "@/domain/job-fit-sim";

export interface FitVariant {
  id: "profile" | "tailored";
  label: string;
  sim: FitSim;
}

/** The tailored resume an "Apply it" would change, and the one fix for what it says now. */
export interface FitDraft {
  rowId: string;
  version: number;
  fix: Fix;
}

export type FitOutcome =
  /** The version that would be uploaded comes first. */
  | { ok: true; variants: FitVariant[]; draft?: FitDraft }
  | { ok: false; reason: "not_found" | "no_profile" | "no_posting" };

export async function runJobFit(
  db: Db,
  userId: string,
  request: { applicationId?: string; posting?: string; title?: string },
  now: Date,
): Promise<FitOutcome> {
  let application: { company: string; role: string; status: string } | null = null;
  if (request.applicationId) {
    const [row] = await db
      .select({ company: applications.company, role: applications.role, status: applications.status })
      .from(applications)
      .where(and(eq(applications.id, request.applicationId), eq(applications.userId, userId)))
      .limit(1);
    if (!row) return { ok: false, reason: "not_found" };
    application = row;
  }
  // Pasted text wins over the captured one.
  const posting = request.posting?.trim() || (request.applicationId ? await getPostingText(db, userId, request.applicationId) : null);
  if (!posting) return { ok: false, reason: "no_posting" };
  const profile = await getProfileFacts(db, userId);
  if (!profile) return { ok: false, reason: "no_profile" };
  const [fit, criteria] = await Promise.all([getFitProfile(db, userId, now), getJobCriteria(db, userId)]);

  const run = (resume: SimResume) =>
    simulateFit({
      resume,
      evidence: profile.source,
      posting,
      title: request.title?.trim() || application?.role || null,
      company: application?.company ?? "",
      experienceMonths: fit.experienceMonths,
      needsSponsorship: fit.needsSponsorship,
      willingToRelocate: fit.willingToRelocate,
      cities: criteria.cities,
    });

  const variants: FitVariant[] = [{ id: "profile", label: "Your profile resume", sim: run(simResumeFromSource(profile.source)) }];
  const tailoredId = request.applicationId ? await getApprovedTailoredId(db, userId, request.applicationId) : null;
  const tailored = tailoredId ? await getTailoredById(db, userId, tailoredId) : null;
  if (tailored) {
    variants.unshift({ id: "tailored", label: "Approved tailored resume", sim: run(simResumeFromTailored(profile.source.basics.fullName, tailored.content)) });
  }
  const latest = application && application.status !== "SUBMITTED" ? await getLatestTailored(db, userId, request.applicationId!) : null;
  if (!latest || latest.status === "REJECTED") return { ok: true, variants };
  const { fix } = run(simResumeFromTailored(profile.source.basics.fullName, latest.content));
  return { ok: true, variants, draft: { rowId: latest.id, version: latest.updatedAt.getTime(), fix } };
}
