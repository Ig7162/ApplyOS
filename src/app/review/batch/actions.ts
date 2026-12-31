"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { approvePrepared } from "@/db/approve";
import { getDemoSettings } from "@/db/demo-mode";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { discardPrepared } from "@/db/prepared";
import { requestRunCancel } from "@/db/run-cancel";
import { logger } from "@/lib/logger";
import { getRedis, getRunQueue } from "@/lib/queue-server";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";
import { enqueueApplicationRun } from "@/queue/enqueue";

// Server Actions are public endpoints: the session is verified here and the queries are owner-scoped.

const id = z.string().uuid();
const approval = z.object({ id, savedAt: z.string().max(40).pipe(z.coerce.date()) });

/**
 * "Looks good": fills the saved form again in the background and holds it for Submit. It never submits. `savedAt` names
 * the answers that were on screen; if they are not the current ones any more, nothing starts.
 */
export async function approveBatchAction(applicationId: string, savedAt: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { userId } = await verifySession();
  const parsed = approval.safeParse({ id: applicationId, savedAt });
  if (!parsed.success) return { ok: false, error: "This one can't be filled again from here." };
  if ((await getDemoSettings(db, userId)).on) return { ok: false, error: "Turn off demo mode first." };
  const result = await approvePrepared(db, userId, parsed.data.id, parsed.data.savedAt, reportKeyring());
  if (!result.ok) return result;
  // Best effort: if Redis is down the row stays QUEUED and the reaper re-enqueues it.
  try {
    await enqueueApplicationRun(getRunQueue(), db, result.id, result.attemptCount);
  } catch (err) {
    logger.warn({ err, applicationId: result.id }, "enqueue failed; reaper will retry");
  }
  revalidatePath("/review");
  revalidatePath("/review/batch");
  revalidatePath("/applications");
  return { ok: true };
}

/**
 * Discard from batch review: a prepared application is discarded, a waiting final review is cancelled. Anything else
 * (not yours, or it has moved on since the card was drawn) is left alone and reported as not done.
 */
export async function discardBatchAction(applicationId: string): Promise<{ ok: boolean }> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(applicationId);
  if (!parsed.success) return { ok: false };
  const app = await getOwnedLiveSummary(db, userId, parsed.data);
  if (!app) return { ok: false };
  let ok = false;
  if (app.status === "AWAITING_HUMAN" && app.humanActionReason === "FINAL_REVIEW") ok = await requestRunCancel(db, getRedis(), userId, app.id);
  else if (app.status === "FAILED" && app.failureCode === "PREPARED") ok = await discardPrepared(db, userId, app.id);
  revalidatePath("/review");
  revalidatePath("/review/batch");
  revalidatePath("/applications");
  return { ok };
}
