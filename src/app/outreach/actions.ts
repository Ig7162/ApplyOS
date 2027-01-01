"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import {
  approveOutreachDraft,
  createOutreachDraft,
  deleteOutreachDraft,
  editOutreachDraft,
  markOutreachSentManually,
  rejectOutreachDraft,
  reopenFailedOutreach,
} from "@/db/outreach-transitions";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { getOutreachQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueOutreachSend } from "@/queue/enqueue";
import { generateOutreachDraft } from "@/db/outreach-generate";
import { GenerationError, generateOutreachInputSchema } from "@/domain/outreach-generation";
import { consumeGenerationQuota } from "@/lib/generation-quota";
import { getPostingFetcher } from "@/lib/job-posting-fetcher-server";
import { getOutreachModel } from "@/lib/outreach-model-server";
import { getRedis } from "@/lib/queue-server";
import { manualDraftFieldErrors, parseManualDraftForm } from "./manual-draft";
import { generationErrorState, outreachErrorState, postingStatusMessage, type OutreachActionState } from "./messages";

const uuid = z.string().uuid();
const version = z.coerce.number().int().positive();

const INVALID: OutreachActionState = { error: "Invalid request." };

function text(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
}

/** Blank clears the field (null); a missing field is left unchanged (undefined). */
function blankToNull(value: string | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  return value.trim() === "" ? null : value;
}

/** Best effort: if Redis is down the draft stays APPROVED and the reaper re-enqueues it. */
async function enqueueSend(draftId: string, version: number): Promise<void> {
  try {
    await enqueueOutreachSend(getOutreachQueue(), draftId, version, env.OUTREACH_SEND_DELAY_MS);
  } catch (err) {
    logger.warn({ err, draftId }, "outreach enqueue failed; reaper will retry");
  }
}

/**
 * Runs an operation and maps expected failures to form state. An operation may return a success message that
 * replaces the default. Revalidates either way so the UI shows the latest version.
 */
async function run(operation: () => Promise<string | void>, success: string): Promise<OutreachActionState> {
  try {
    const custom = await operation();
    revalidatePath("/outreach");
    return { ok: true, message: custom ?? success };
  } catch (err) {
    const state = outreachErrorState(err);
    if (!state) throw err;
    revalidatePath("/outreach");
    return state;
  }
}

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

export async function editOutreachAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const draftId = uuid.safeParse(formData.get("draftId"));
  if (!draftId.success) return INVALID;

  return run(
    async () => {
      await editOutreachDraft(db, userId, draftId.data, {
        expectedVersion: formData.get("expectedVersion"),
        recruiterName: text(formData, "recruiterName"),
        recruiterEmail: blankToNull(text(formData, "recruiterEmail")),
        recruiterLinkedinUrl: blankToNull(text(formData, "recruiterLinkedinUrl")),
        subject: blankToNull(text(formData, "subject")),
        editedMessage: blankToNull(text(formData, "editedMessage")),
      });
    },
    "Saved. Approval is cleared until you approve this version.",
  );
}

export async function approveOutreachAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const draftId = uuid.safeParse(formData.get("draftId"));
  const expectedVersion = version.safeParse(formData.get("expectedVersion"));
  if (!draftId.success || !expectedVersion.success) return INVALID;

  return run(async () => {
    const draft = await approveOutreachDraft(db, userId, { draftId: draftId.data, expectedVersion: expectedVersion.data });
    // LinkedIn is draft-only: the user sends it. Only email is queued, after an undo window.
    if (draft.channel !== "EMAIL") return;
    await enqueueSend(draft.id, draft.contentVersion);
    return `Approved. It will be sent in about ${Math.round(env.OUTREACH_SEND_DELAY_MS / 1000)} seconds unless you edit or reject it.`;
  }, "Approved.");
}

export async function rejectOutreachAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const draftId = uuid.safeParse(formData.get("draftId"));
  if (!draftId.success) return INVALID;
  return run(async () => {
    await rejectOutreachDraft(db, userId, draftId.data);
  }, "Rejected.");
}

export async function deleteOutreachAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  if ((await getDemoSettings(db, userId)).on) return { error: "Turn demo mode off to delete drafts." };
  const draftId = uuid.safeParse(formData.get("draftId"));
  if (!draftId.success) return INVALID;
  return run(async () => {
    await deleteOutreachDraft(db, userId, draftId.data);
  }, "Deleted.");
}

export async function markOutreachSentAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const draftId = uuid.safeParse(formData.get("draftId"));
  if (!draftId.success) return INVALID;
  return run(async () => {
    await markOutreachSentManually(db, userId, draftId.data);
  }, "Marked as sent.");
}

export async function reopenOutreachAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const draftId = uuid.safeParse(formData.get("draftId"));
  if (!draftId.success) return INVALID;
  return run(async () => {
    await reopenFailedOutreach(db, userId, draftId.data);
  }, "Reopened. Review and approve it again.");
}

function blankToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

/** Writes a DRAFT with the model. It still needs your review and approval before anything is sent. */
export async function generateOutreachAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const model = getOutreachModel();
  if (!model) return generationErrorState(new GenerationError("NOT_CONFIGURED", "not configured")) ?? INVALID;

  const parsed = generateOutreachInputSchema.safeParse({
    applicationId: text(formData, "applicationId"),
    channel: text(formData, "channel"),
    recruiterName: text(formData, "recruiterName"),
    recruiterEmail: blankToUndefined(text(formData, "recruiterEmail")),
    recruiterLinkedinUrl: blankToUndefined(text(formData, "recruiterLinkedinUrl")),
    note: blankToUndefined(text(formData, "note")),
    postingText: blankToUndefined(text(formData, "postingText")),
    fetchPosting: formData.get("fetchPosting") === "on",
  });
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };

  // Fail closed: if the counter is unavailable, do not make a paid call.
  let allowed = false;
  try {
    allowed = (await consumeGenerationQuota(getRedis(), userId, env.OUTREACH_GEN_PER_HOUR)).allowed;
  } catch (err) {
    logger.warn({ err }, "generation quota check failed");
    return { error: "Couldn't start a draft right now. Try again in a moment." };
  }
  if (!allowed) return generationErrorState(new GenerationError("RATE_LIMITED", "limit")) ?? INVALID;

  try {
    const { posting } = await generateOutreachDraft(db, model, userId, parsed.data, getPostingFetcher());
    revalidatePath("/outreach");
    return { ok: true, message: postingStatusMessage(posting) };
  } catch (err) {
    const state = generationErrorState(err) ?? outreachErrorState(err);
    if (!state) throw err;
    return state;
  }
}

/** Saves a draft the user wrote themselves. No model, no cost. It still needs review and approval like any other. */
export async function createManualDraftAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const parsed = parseManualDraftForm(formData);
  if (!parsed.success) return { fieldErrors: manualDraftFieldErrors(parsed.error) };

  return run(async () => {
    await createOutreachDraft(db, userId, "USER", parsed.data);
    return "Draft saved. Review and approve it below.";
  }, "Draft saved.");
}
