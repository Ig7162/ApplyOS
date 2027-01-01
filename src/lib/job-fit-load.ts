/** Owner-scoped inputs for the job-fit simulator. Reads only; nothing is stored or logged. */
import { getJobSearches } from "@/db/job-searches";
import { and, eq } from "drizzle-orm";
import { getPostingText } from "@/db/ats-mirror";
import type { Db } from "@/db/application-transitions";
import { getFitProfile } from "@/db/jobs";
import { applications } from "@/db/schema";
import { bestProject, type BestProject } from "@/domain/best-project";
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

export interface FitProject extends BestProject {
  /** Where it sits on the tailored resume; null without one. */
  tailored: "first" | "lower" | "absent" | null;
}

export type FitOutcome =
  /** The version that would be uploaded comes first. */
  | { ok: true; variants: FitVariant[]; draft?: FitDraft; project: FitProject | null; company: string }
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
  const [fit, criteria] = await Promise.all([getFitProfile(db, userId, now), getJobSearches(db, userId)]);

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
      cities: [...new Set(criteria.flatMap((c) => c.cities))],
    });

  const variants: FitVariant[] = [{ id: "profile", label: "Your profile resume", sim: run(simResumeFromSource(profile.source)) }];
  const tailoredId = request.applicationId ? await getApprovedTailoredId(db, userId, request.applicationId) : null;
  const tailored = tailoredId ? await getTailoredById(db, userId, tailoredId) : null;
  if (tailored) {
    variants.unshift({ id: "tailored", label: "Approved tailored resume", sim: run(simResumeFromTailored(profile.source.basics.fullName, tailored.content)) });
  }
  const latest = application && application.status !== "SUBMITTED" ? await getLatestTailored(db, userId, request.applicationId!) : null;
  const shown = latest && latest.status !== "REJECTED" ? latest : tailored;
  const best = bestProject(profile.source, posting, request.title?.trim() || application?.role || null, application?.company ?? "");
  const at = best && shown ? shown.content.projects.findIndex((p) => p.name.toLowerCase() === best.name.toLowerCase()) : null;
  const project: FitProject | null = best ? { ...best, tailored: at === null ? null : at === 0 ? "first" : at > 0 ? "lower" : "absent" } : null;
  const base = { ok: true as const, variants, project, company: application?.company ?? "" };
  if (!latest || latest.status === "REJECTED") return base;
  const { fix } = run(simResumeFromTailored(profile.source.basics.fullName, latest.content));
  return { ...base, draft: { rowId: latest.id, version: latest.updatedAt.getTime(), fix } };
}
