"use server";

import { revalidatePath } from "next/cache";
import { returnAnswered } from "@/lib/return-answered";
import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { getCoverLetter, saveCoverSettings, setCoverState } from "@/db/cover-letters";
import { coverLetterModeSchema, LETTER_MAX_CHARS, type LetterIssue } from "@/domain/cover-letter";
import { reviewLetter } from "@/lib/cover-letter-service";
import { getRedis, getResumeTailorQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueCoverLetter } from "@/queue/cover-letter";
import { sendRunSignal } from "@/queue/enqueue";

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

const uuid = z.string().uuid();
const version = z.number().int().nonnegative();
const livePath = (id: string) => `/applications/${id}/live`;

export interface CoverSettingsState {
  message?: string;
  error?: string;
}

export async function saveCoverSettingsAction(_prev: CoverSettingsState, fd: FormData): Promise<CoverSettingsState> {
  const { userId } = await verifySession();
  const mode = coverLetterModeSchema.safeParse(fd.get("mode"));
  if (!mode.success) return { error: "Invalid request." };
  const on = (key: string) => fd.get(key) === "on";
  await saveCoverSettings(db, userId, { mode: mode.data, autoUse: on("autoUse"), includeLinks: on("includeLinks"), includeContact: on("includeContact") });
  revalidatePath("/profile");
  return { message: "Saved." };
}

/** "Write a cover letter" / "Write it again". */
export async function writeCoverLetterAction(applicationId: string, rewrite: boolean): Promise<{ error?: string }> {
  const { userId } = await verifySession();
  if (!uuid.safeParse(applicationId).success) return { error: "Invalid request." };
  if (!(await setCoverState(db, userId, applicationId, { generation: "QUEUED", formState: null }))) return { error: "Application not found." };
  try {
    await enqueueCoverLetter(getResumeTailorQueue(), userId, applicationId, rewrite === true);
  } catch {
    await setCoverState(db, userId, applicationId, { generation: "FAILED" });
    return { error: "Couldn't start. Try again." };
  }
  revalidatePath(livePath(applicationId));
  return {};
}

const reviewSchema = z.object({
  applicationId: uuid,
  version,
  text: z.string().max(LETTER_MAX_CHARS * 2).optional(),
  confirm: z.object({ sentence: z.string().max(LETTER_MAX_CHARS), code: z.string().max(40) }).optional(),
  action: z.enum(["approve", "reject"]).optional(),
});

export interface ReviewState {
  version?: number;
  issues?: LetterIssue[];
  status?: "DRAFT" | "APPROVED" | "REJECTED";
  error?: string;
}

const REVIEW_ERRORS = {
  NOT_FOUND: "Cover letter not found.",
  CHANGED: "The letter changed somewhere else. Reload the page.",
  ERRORS: "Fix or confirm the errors first.",
} as const;

/** Autosave, "This is true", Approve and Don't use. Approving while the run waits sends it to the form. */
export async function reviewCoverLetterAction(input: z.input<typeof reviewSchema>): Promise<ReviewState> {
  const { userId } = await verifySession();
  const parsed = reviewSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid request." };
  const { applicationId, version: expectedVersion, text, confirm, action } = parsed.data;
  const result = await reviewLetter(db, {
    userId, applicationId, expectedVersion,
    ...(text === undefined ? {} : { text }), ...(confirm ? { confirm } : {}), ...(action ? { action } : {}),
  });
  if (!result.ok) return { error: REVIEW_ERRORS[result.reason] };
  if (action === "approve") {
    await deliver(userId, applicationId);
    // A prepared application that was waiting for this letter carries on.
    await returnAnswered(userId);
  }
  // Autosaves don't revalidate: fresh props would fight the text being typed.
  if (action) revalidatePath(livePath(applicationId));
  const row = await getCoverLetter(db, userId, applicationId);
  return { version: result.version, issues: row?.lint?.issues ?? [], status: row?.status ?? "DRAFT" };
}

/** Sends the approved letter to a waiting run. The worker re-checks everything. */
async function deliver(userId: string, applicationId: string): Promise<void> {
  const [app, row] = await Promise.all([getOwnedLiveSummary(db, userId, applicationId), getCoverLetter(db, userId, applicationId)]);
  if (app?.status !== "AWAITING_HUMAN" || row?.status !== "APPROVED") return;
  // Before the signal, so the worker's answer is never overwritten.
  await setCoverState(db, userId, applicationId, { formState: "SENDING" });
  try {
    await sendRunSignal(getRedis(), applicationId, {
      kind: "SET_COVER_LETTER", coverLetterId: row.id, version: row.version, attempt: app.attemptCount, actor: "USER", userId, at: new Date().toISOString(),
    });
  } catch {
    await setCoverState(db, userId, applicationId, { formState: "FAILED" });
  }
}

/** "Add it to the form" again, after a BUSY or failed delivery. */
export async function sendCoverLetterAction(applicationId: string): Promise<{ error?: string }> {
  const { userId } = await verifySession();
  if (!uuid.safeParse(applicationId).success) return { error: "Invalid request." };
  await deliver(userId, applicationId);
  revalidatePath(livePath(applicationId));
  return {};
}
