"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import {
  approveOutreachDraft,
  editOutreachDraft,
  markOutreachSentManually,
  rejectOutreachDraft,
  reopenFailedOutreach,
} from "@/db/outreach-transitions";
import { verifySession } from "@/lib/session";
import { outreachErrorState, type OutreachActionState } from "./messages";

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

/** Runs an operation and maps expected failures to form state. Revalidates either way so the UI shows the latest version. */
async function run(operation: () => Promise<unknown>, success: string): Promise<OutreachActionState> {
  try {
    await operation();
    revalidatePath("/outreach");
    return { ok: true, message: success };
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
    () =>
      editOutreachDraft(db, userId, draftId.data, {
        expectedVersion: formData.get("expectedVersion"),
        recruiterName: text(formData, "recruiterName"),
        recruiterEmail: blankToNull(text(formData, "recruiterEmail")),
        recruiterLinkedinUrl: blankToNull(text(formData, "recruiterLinkedinUrl")),
        subject: blankToNull(text(formData, "subject")),
        editedMessage: blankToNull(text(formData, "editedMessage")),
      }),
    "Saved. Approval is cleared until you approve this version.",
  );
}

export async function approveOutreachAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const draftId = uuid.safeParse(formData.get("draftId"));
  const expectedVersion = version.safeParse(formData.get("expectedVersion"));
  if (!draftId.success || !expectedVersion.success) return INVALID;

  return run(
    () => approveOutreachDraft(db, userId, { draftId: draftId.data, expectedVersion: expectedVersion.data }),
    "Approved.",
  );
}

export async function rejectOutreachAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const draftId = uuid.safeParse(formData.get("draftId"));
  if (!draftId.success) return INVALID;
  return run(() => rejectOutreachDraft(db, userId, draftId.data), "Rejected.");
}

export async function markOutreachSentAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const draftId = uuid.safeParse(formData.get("draftId"));
  if (!draftId.success) return INVALID;
  return run(() => markOutreachSentManually(db, userId, draftId.data), "Marked as sent.");
}

export async function reopenOutreachAction(_prev: OutreachActionState, formData: FormData): Promise<OutreachActionState> {
  const { userId } = await verifySession();
  const draftId = uuid.safeParse(formData.get("draftId"));
  if (!draftId.success) return INVALID;
  return run(() => reopenFailedOutreach(db, userId, draftId.data), "Reopened. Review and approve it again.");
}
