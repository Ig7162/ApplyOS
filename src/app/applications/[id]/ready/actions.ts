"use server";

import { z } from "zod";
import { db } from "@/db";
import { getSubmitState, submitOffer } from "@/db/ready";
import { getRunReport } from "@/db/run-reports";
import { logger } from "@/lib/logger";
import { getRedis } from "@/lib/queue-server";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";
import { sendRunSignal } from "@/queue/enqueue";

// Server Actions are public endpoints: the session is verified here and every query is owner-scoped.

const id = z.string().uuid();

export type SubmitNowResult = { ok: true; at: string } | { ok: false; error: string };

/** "Submit": asks the run to read the form again and press Submit once. It is the user's own click. */
export async function submitNowAction(applicationId: string): Promise<SubmitNowResult> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(applicationId);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  const state = await getSubmitState(db, userId, parsed.data);
  if (!state) return { ok: false, error: "Not found." };
  const offer = submitOffer(state, await getRunReport(db, userId, parsed.data, reportKeyring()));
  if (!offer.offer) return { ok: false, error: offer.why };
  const at = new Date().toISOString();
  try {
    await sendRunSignal(getRedis(), parsed.data, { kind: "SUBMIT_NOW", attempt: state.attemptCount, actor: "USER", userId, at });
  } catch (err) {
    logger.warn({ err, applicationId: parsed.data }, "could not send the submit signal");
    return { ok: false, error: "Couldn't reach the run. Try again, or use the live view." };
  }
  return { ok: true, at };
}

export interface SubmitProgress {
  status: string;
  failureCode: string | null;
  /** Why the tap sent at `since` did not submit. Null while unknown. */
  reasons: string[] | null;
  result: "BLOCKED" | "UNCONFIRMED" | null;
}

export async function submitProgressAction(applicationId: string, since: string): Promise<SubmitProgress | null> {
  const { userId } = await verifySession();
  const parsed = z.object({ id, since: z.string().max(40) }).safeParse({ id: applicationId, since });
  if (!parsed.success) return null;
  const state = await getSubmitState(db, userId, parsed.data.id);
  if (!state) return null;
  const note = state.note?.at === parsed.data.since ? state.note : null;
  return { status: state.status, failureCode: state.failureCode, reasons: note?.reasons ?? null, result: note?.result ?? null };
}
