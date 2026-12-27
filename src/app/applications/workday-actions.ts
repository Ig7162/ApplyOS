"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { logger } from "@/lib/logger";
import { approveWorkdayChoice, reopenForOwnSignIn, type WorkdayApproval } from "@/lib/workday-approval";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { getRedis, getRunQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueApplicationRun } from "@/queue/enqueue";

// Server Actions are public endpoints: the session is verified here and the run is owner-scoped.

const input = z.object({ applicationId: z.string().uuid(), choice: z.enum(["CREATE_ACCOUNT", "USE_SAVED_ACCOUNT"]) });

/** For a prepared application the tap also reopens it, so its run is enqueued here. */
async function finish({ reopened, ...result }: WorkdayApproval): Promise<{ ok: boolean; error?: string }> {
  if (!reopened) return result;
  // Best effort: if Redis is down the row stays QUEUED and the reaper re-enqueues it.
  try {
    await enqueueApplicationRun(getRunQueue(), db, reopened.id, reopened.attempt);
  } catch (err) {
    logger.warn({ err, applicationId: reopened.id }, "enqueue failed; reaper will retry");
  }
  revalidatePath("/review");
  revalidatePath("/applications");
  revalidatePath(`/applications/${reopened.id}/live`);
  revalidatePath(`/applications/${reopened.id}/ready`);
  return result;
}

export async function chooseWorkdayAction(applicationId: string, choice: string): Promise<{ ok: boolean; error?: string }> {
  const { userId } = await verifySession();
  const parsed = input.safeParse({ applicationId, choice });
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  return finish(await approveWorkdayChoice(db, getRedis(), { userId, ...parsed.data, keyring: usableVaultKeyring() }));
}

export async function signInMyselfAction(applicationId: string): Promise<{ ok: boolean; error?: string }> {
  const { userId } = await verifySession();
  const parsed = input.shape.applicationId.safeParse(applicationId);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  return finish(await reopenForOwnSignIn(db, getRedis(), { userId, applicationId: parsed.data }));
}
