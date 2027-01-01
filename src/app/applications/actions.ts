"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { bulkDiscard, bulkRetry } from "@/db/bulk-applications";
import { BULK_LIMIT, discardMessage, retryMessage } from "@/domain/bulk";
import { TransitionConflictError } from "@/db/application-transitions";
import { cancelQueuedApplication, createApplication, newApplicationInput, retryApplication, SubmitUnknownError } from "@/db/applications";
import { getOvernightSettings, queueForTonight } from "@/db/overnight";
import { dailyCapMessage, getDailyRunCap, withRunSlot } from "@/db/run-quota";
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
const addIntent = z.enum(["tonight"]).nullable();
const OVERNIGHT_OFF = "Overnight batch mode is off. Turn it on under Profile, Automation.";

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

  const intent = addIntent.safeParse(formData.get("intent"));
  if (!intent.success) return { error: "Invalid request." };
  const tonight = intent.data === "tonight";
  // Checked before anything is created: a row that cannot be held would otherwise sit queued with no run job.
  if (tonight && !(await getOvernightSettings(db, userId)).enabled) return { error: OVERNIGHT_OFF };

  // Ticked on the paste box. "Queue for tonight" is the opposite of now.
  const fastLane = !tonight && formData.get("doItNow") === "yes";

  const slot = await withRunSlot(db, userId, new Date(), () => createApplication(db, userId, parsed.data, { fastLane }), (r) => r.kind === "created");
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
      if (tonight) {
        // No run job: the overnight scheduler makes it when it releases the application.
        const held = await queueForTonight(db, userId, result.id);
        revalidatePath("/applications");
        return held.kind === "held" ? { ok: true, message: "Queued for tonight." } : { error: "Saved, but it could not be held for tonight." };
      }
      await enqueue(result.id, result.attemptCount);
      revalidatePath("/applications");
      return { ok: true, message: fastLane ? "On it. You'll get a notification when it's filled." : "Queued." };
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
  revalidatePath("/review");
}

/** Holds a queued application, or retries a failed one, for the overnight window. Never enqueues a run job. */
export async function queueForTonightAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(formData.get("id"));
  if (!parsed.success) return;
  try {
    const result = await queueForTonight(db, userId, parsed.data);
    if (result.kind === "daily_cap") redirect("/applications?limit=1");
    // Drop any run job already waiting: the hold, not the job, now decides when it runs.
    if (result.kind === "held") await getRunQueue().remove(parsed.data).catch(() => undefined);
  } catch (err) {
    // SubmitUnknownError: the list shows the warning and the box to tick.
    if (!(err instanceof TransitionConflictError || err instanceof SubmitUnknownError)) throw err;
  }
  revalidatePath("/applications");
}

/** The ticked rows: "discard" (saved forms) or "retry" (failed ones). Same rules as one row at a time. */
export async function bulkApplicationsAction(_prev: QueueFormState, formData: FormData): Promise<QueueFormState> {
  const { userId } = await verifySession();
  const parsed = z.array(id).max(BULK_LIMIT).safeParse(formData.getAll("ids"));
  if (!parsed.success) return { error: `Tick at most ${BULK_LIMIT} at a time.` };
  if (parsed.data.length === 0) return { error: "Tick at least one application." };
  const intent = z.enum(["discard", "retry"]).safeParse(formData.get("intent"));
  if (!intent.success) return { error: "Invalid request." };
  let message: string;
  if (intent.data === "discard") {
    message = discardMessage(await bulkDiscard(db, userId, parsed.data));
  } else {
    const result = await bulkRetry(db, userId, parsed.data);
    for (const q of result.queued) await enqueue(q.id, q.attemptCount);
    message = retryMessage(result, result.capped > 0 ? dailyCapMessage(await getDailyRunCap(db, userId)) : null);
  }
  revalidatePath("/applications");
  revalidatePath("/review");
  return { ok: true, message };
}
