"use server";

import { z } from "zod";
import { db } from "@/db";
import { runJobFit, type FitVariant } from "@/lib/job-fit-load";
import { verifySession } from "@/lib/session";

export interface JobFitState {
  error?: string;
  variants?: FitVariant[];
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
  return outcome.ok ? { variants: outcome.variants } : { error: MESSAGES[outcome.reason] };
}
