"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { TransitionConflictError } from "@/db/application-transitions";
import { cancelQueuedApplication, createApplication, newApplicationInput, retryApplication } from "@/db/applications";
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

  const result = await createApplication(db, userId, parsed.data);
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
  try {
    const app = await retryApplication(db, userId, parsed.data);
    if (app) await enqueue(app.id, app.attemptCount);
  } catch (err) {
    if (!(err instanceof TransitionConflictError)) throw err;
  }
  revalidatePath("/applications");
}
