"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { createExpediteDraft, notifyOfferDeadline, recordOutcome, undoLastOutcome } from "@/db/outcomes";
import { logger } from "@/lib/logger";
import { createPushSender } from "@/lib/push";
import { loadPushEnv } from "@/lib/push-env";
import { verifySession } from "@/lib/session";

export interface OutcomeFormState {
  message?: string;
  error?: string;
}

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
};

function refresh(id: string) {
  revalidatePath("/applications");
  revalidatePath(`/applications/${id}/live`);
  revalidatePath(`/applications/${id}/ready`);
}

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

export async function recordOutcomeAction(_prev: OutcomeFormState, form: FormData): Promise<OutcomeFormState> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(form.get("applicationId"));
  if (!id.success) return { error: "Invalid request." };
  const stage = text(form, "stage");
  const result = await recordOutcome(db, userId, {
    applicationId: id.data,
    stage,
    on: text(form, "on"),
    // The field is always in the form; it only counts for an offer.
    offerDeadline: stage === "OFFER" ? text(form, "offerDeadline") : undefined,
    interviewAt: stage === "INTERVIEW" ? text(form, "interviewAt") : undefined,
    note: text(form, "note"),
  });
  if (!result.ok) return { error: result.error };
  if (result.stage === "OFFER" && result.offerDeadline) {
    try {
      await notifyOfferDeadline(db, userId, id.data, createPushSender({ db, vapid: loadPushEnv().vapid, log: logger }));
    } catch (err) {
      logger.warn({ errName: err instanceof Error ? err.name : "unknown", applicationId: id.data }, "offer deadline push failed");
    }
  }
  refresh(id.data);
  return { message: "Saved." };
}

export async function undoOutcomeAction(form: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(form.get("applicationId"));
  if (!id.success) return;
  await undoLastOutcome(db, userId, id.data);
  refresh(id.data);
}

export async function expediteDraftAction(_prev: OutcomeFormState, form: FormData): Promise<OutcomeFormState> {
  const { userId } = await verifySession();
  const result = await createExpediteDraft(db, userId, {
    applicationId: form.get("applicationId"),
    channel: form.get("channel"),
    recruiterName: form.get("recruiterName"),
    recruiterEmail: text(form, "recruiterEmail"),
    recruiterLinkedinUrl: text(form, "recruiterLinkedinUrl"),
  });
  if (!result.ok) return { error: result.error };
  revalidatePath("/outreach");
  return { message: "Draft saved. Review and approve it under Outreach." };
}
