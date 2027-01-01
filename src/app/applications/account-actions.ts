"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { logger } from "@/lib/logger";
import { getRedis, getRunQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { approveAccounts, approveSiteChoice, reopenSiteForOwnSignIn } from "@/lib/site-approval";
import type { WorkdayApproval } from "@/lib/workday-approval";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { enqueueApplicationRun } from "@/queue/enqueue";

// Server Actions are public endpoints: the session is verified here and every read is owner-scoped. The browser names
// applications only; the site comes from the database.

const id = z.string().uuid();
const DEMO = "Demo mode is on: this is read only.";

/** For a prepared application the tap also reopens it, so its run is enqueued here. */
async function finish({ reopened, ...result }: WorkdayApproval): Promise<{ ok: boolean; error?: string }> {
  if (!reopened) return result;
  // Best effort: if Redis is down the row stays QUEUED and the reaper re-enqueues it.
  try {
    await enqueueApplicationRun(getRunQueue(), db, reopened.id, reopened.attempt);
  } catch (err) {
    logger.warn({ err, applicationId: reopened.id }, "enqueue failed; reaper will retry");
  }
  for (const path of ["/review", "/applications", `/applications/${reopened.id}/live`, `/applications/${reopened.id}/ready`]) revalidatePath(path);
  return result;
}

export async function chooseSiteAccountAction(applicationId: string, choice: string): Promise<{ ok: boolean; error?: string }> {
  const { userId } = await verifySession();
  if ((await loadDemo(db, userId)).on) return { ok: false, error: DEMO };
  const parsed = z.object({ applicationId: id, choice: z.enum(["CREATE_ACCOUNT", "USE_SAVED_ACCOUNT"]) }).safeParse({ applicationId, choice });
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  return finish(await approveSiteChoice(db, getRedis(), { userId, ...parsed.data, keyring: usableVaultKeyring() }));
}

export async function ownSiteSignInAction(applicationId: string): Promise<{ ok: boolean; error?: string }> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(applicationId);
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  return finish(await reopenSiteForOwnSignIn(db, getRedis(), { userId, applicationId: parsed.data }));
}

export interface CreateAndSignInState {
  approved?: number;
  waitingOnSite?: number;
  failed?: number;
  error?: string;
}

/** "Create and sign in" on /review: the ticked jobs, one per site. */
export async function createAndSignInAction(_prev: CreateAndSignInState, formData: FormData): Promise<CreateAndSignInState> {
  const { userId } = await verifySession();
  if ((await loadDemo(db, userId)).on) return { error: DEMO };
  const parsed = z.array(id).min(1).max(200).safeParse(formData.getAll("id"));
  if (!parsed.success) return { error: "Tick at least one job." };
  const { reopened, ...out } = await approveAccounts(db, getRedis(), { userId, applicationIds: parsed.data, keyring: usableVaultKeyring() });
  for (const r of reopened) await finish({ ok: true, reopened: r });
  revalidatePath("/review");
  return out;
}
