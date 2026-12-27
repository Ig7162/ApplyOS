"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { fitApply } from "@/domain/draft-apply";
import { getLatestTailored } from "@/db/tailored-resumes";
import { runJobFit, type FitDraft, type FitProject, type FitVariant } from "@/lib/job-fit-load";
import { getStorage } from "@/lib/storage-server";
import { reviewTailored } from "@/lib/tailored-resume-service";
import { verifySession } from "@/lib/session";

export interface JobFitState {
  error?: string;
  variants?: FitVariant[];
  /** What was simulated, so "Apply it" can repeat it. */
  request?: FitRequest;
  draft?: FitDraft;
  project?: FitProject | null;
}

const input = z.object({
  applicationId: z.union([z.literal(""), z.string().uuid()]),
  title: z.string().max(200),
  posting: z.string().max(20_000, "That posting is too long. Paste the description only."),
});

const MESSAGES = {
  not_found: "That application was not found.",
  no_profile: "Add your resume details on your profile first.",
  no_posting: "Choose an application or paste a job posting.",
} as const;

/** Runs on request; the posting and the result are not saved. */
export async function simulateJobFitAction(_prev: JobFitState, formData: FormData): Promise<JobFitState> {
  const { userId } = await verifySession();
  const parsed = input.safeParse({
    applicationId: formData.get("applicationId") ?? "",
    title: formData.get("title") ?? "",
    posting: formData.get("posting") ?? "",
  });
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "";
    return { error: message.includes("too long") ? message : "Check the form and try again." };
  }
  const outcome = await runJobFit(db, userId, parsed.data, new Date());
  if (!outcome.ok) return { error: MESSAGES[outcome.reason] };
  const demo = await loadDemo(db, userId);
  return demo.on
    ? { variants: demo.mask(outcome.variants), project: demo.mask(outcome.project) }
    : { variants: outcome.variants, project: outcome.project, draft: outcome.draft, request: parsed.data };
}

export interface FitRequest {
  applicationId: string;
  title: string;
  posting: string;
}

const applyInput = z.object({
  request: input.extend({ applicationId: z.string().uuid() }),
  rowId: z.string().uuid(),
  version: z.number().int().nonnegative(),
  words: z.string().max(200).optional(),
});

/** "Apply it to the tailored resume". The fix is worked out again here: nothing about it is taken from the browser. */
export async function applyFitFixAction(request: FitRequest, rowId: string, version: number, words?: string): Promise<{ version?: number; error?: string }> {
  const { userId } = await verifySession();
  const parsed = applyInput.safeParse({ request, rowId, version, words });
  if (!parsed.success) return { error: "Invalid request." };
  const { applicationId } = parsed.data.request;
  const changed = { error: "The tailored resume changed. Reload the page." };
  const outcome = await runJobFit(db, userId, parsed.data.request, new Date());
  const row = await getLatestTailored(db, userId, applicationId);
  if (!outcome.ok || !outcome.draft || !row || row.id !== rowId || outcome.draft.version !== version) return changed;
  const apply = fitApply(outcome.draft.fix, row.content, parsed.data.words);
  if (!apply) return { error: "This suggestion can't be applied by itself. Edit the tailored resume." };
  const result = await reviewTailored(db, getStorage(), { userId, applicationId, id: rowId, edits: {}, approve: false, apply, expectedVersion: version });
  if (!result.ok) return result.reason === "REFUSED" ? { error: `Not applied: ${result.detail}.` } : changed;
  revalidatePath(`/applications/${applicationId}/live`);
  return { version: (await getLatestTailored(db, userId, applicationId))?.updatedAt.getTime() };
}
