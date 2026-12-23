"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { TransitionConflictError } from "@/db/application-transitions";
import { cancelQueuedApplication, createApplication, newApplicationInput, retryApplication, SubmitUnknownError } from "@/db/applications";
import { dailyCapMessage, withRunSlot } from "@/db/run-quota";
import { logger } from "@/lib/logger";
import { getRunQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueApplicationRun } from "@/queue/enqueue";

export interface QueueFormState {
  ok?: boolean;
  message?: string;
  error?: string;
  fieldErrors?: Record<string, string[] | undefined>;
}

const id = z.string().uuid();

/** Best effort: if Redis is down the row stays QUEUED and the reaper re-enqueues it. */
async function enqueue(applicationId: string, attempt: number) {
  try {
    await enqueueApplicationRun(getRunQueue(), db, applicationId, attempt);
  } catch (err) {
    logger.warn({ err, applicationId }, "enqueue failed; reaper will retry");
  }
}

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

export async function addApplicationAction(_prev: QueueFormState, formData: FormData): Promise<QueueFormState> {
  const { userId } = await verifySession();
  const parsed = newApplicationInput.safeParse({
    jobUrl: formData.get("jobUrl"),
    company: formData.get("company"),
    role: formData.get("role"),
  });
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };

  const slot = await withRunSlot(db, userId, new Date(), () => createApplication(db, userId, parsed.data), (r) => r.kind === "created");
  if (!slot.allowed) return { error: dailyCapMessage(slot.cap) };
  const result = slot.value;
  switch (result.kind) {
    case "invalid":
      return { fieldErrors: { jobUrl: [result.error] } };
    case "no_profile":
      return { error: "Save your profile first (Profile & resume), then queue applications." };
    case "duplicate":
      return { message: "You already queued that posting." };
    case "created":
      await enqueue(result.id, result.attemptCount);
      revalidatePath("/applications");
      return { ok: true, message: "Queued." };
  }
}

export async function cancelApplicationAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(formData.get("id"));
  if (!parsed.success) return;
  try {
    if (await cancelQueuedApplication(db, userId, parsed.data)) {
      await getRunQueue().remove(parsed.data).catch(() => undefined);
    }
  } catch (err) {
    if (!(err instanceof TransitionConflictError)) throw err; // it started or finished meanwhile
  }
  revalidatePath("/applications");
}

export async function retryApplicationAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(formData.get("id"));
  if (!parsed.success) return;
  const checkedNotSubmitted = formData.get("checkedNotSubmitted") === "yes";
  try {
    const slot = await withRunSlot(db, userId, new Date(), () => retryApplication(db, userId, parsed.data, { checkedNotSubmitted }), (app) => app !== null);
    if (!slot.allowed) redirect("/applications?limit=1");
    if (slot.value) await enqueue(slot.value.id, slot.value.attemptCount);
  } catch (err) {
    // SubmitUnknownError: the list shows the warning and the box to tick.
    if (!(err instanceof TransitionConflictError || err instanceof SubmitUnknownError)) throw err;
  }
  revalidatePath("/applications");
}
