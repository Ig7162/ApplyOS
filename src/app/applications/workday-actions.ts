"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { logger } from "@/lib/logger";
import { approveWorkdayAccounts, approveWorkdayChoice, reopenForOwnSignIn, type WorkdayApproval } from "@/lib/workday-approval";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { getRedis, getRunQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { signInToAll } from "@/lib/workday-sign-in";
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

export interface BulkApprovalState {
  approved?: number;
  failed?: number;
  error?: string;
}

/** "Create them all": the ticked employers of /review/workday-accounts. */
export async function approveWorkdayAccountsAction(_prev: BulkApprovalState, formData: FormData): Promise<BulkApprovalState> {
  const { userId } = await verifySession();
  if ((await loadDemo(db, userId)).on) return { error: "Demo mode is on: this is read only." };
  const parsed = z.array(input.shape.applicationId).min(1).max(200).safeParse(formData.getAll("id"));
  if (!parsed.success) return { error: "Tick at least one company." };
  const keyring = usableVaultKeyring();
  const out = await approveWorkdayAccounts(db, getRedis(), { userId, applicationIds: parsed.data, keyring });
  for (const reopened of out.reopened) await finish({ ok: true, reopened });
  revalidatePath("/review");
  revalidatePath("/review/workday-accounts");
  return { approved: out.approved, failed: out.failed };
}

export interface SignInAllState {
  started?: number;
  following?: number;
  capped?: number;
  failed?: number;
  needsUser?: string[];
  error?: string;
}

/** "Sign in to all": every employer with a saved account, one run each first. Nothing is submitted. */
export async function signInToAllAction(): Promise<SignInAllState> {
  const { userId } = await verifySession();
  if ((await loadDemo(db, userId)).on) return { error: "Demo mode is on: this is read only." };
  const keyring = usableVaultKeyring();
  if (!keyring) return { error: "Saving accounts isn’t set up on this server yet." };
  const { reopened, ...out } = await signInToAll(db, getRedis(), { userId, keyring });
  for (const r of reopened) await finish({ ok: true, reopened: r });
  revalidatePath("/review");
  revalidatePath("/review/workday-accounts");
  return out;
}
