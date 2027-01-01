import type { Redis } from "ioredis";
import type { Db } from "@/db/application-transitions";
import { listPrepared, resumePrepared } from "@/db/prepared";
import { getReviewQueue } from "@/db/review-queue";
import { getPreparedWorkdayPrompt, getWorkdayAutoCreate, getWorkdayPrompt, type WorkdayPrompt } from "@/db/workday-accounts";
import type { WorkdayChoice } from "@/domain/workday-account";
import { sendRunSignal } from "@/queue/enqueue";
import type { VaultKeyring } from "./workday-crypto";
import { clearPendingChoice, savePendingChoice } from "./workday-pending-choice";

export interface WorkdayApproval {
  ok: boolean;
  error?: string;
  /** A prepared application went back to QUEUED: the caller enqueues its run. */
  reopened?: { id: string; attempt: number };
}

const UNAVAILABLE = "That action isn't available in the current state.";

/** Why this choice cannot be taken, or null. */
function refusal(prompt: WorkdayPrompt, choice: WorkdayChoice, keyring: VaultKeyring | null): string | null {
  if (!keyring) return "VAULT_ENCRYPTION_KEY is not set on the server, so ApplyOS can't keep a password.";
  if (choice === "CREATE_ACCOUNT" && prompt.account) return "ApplyOS already has an account saved for this employer.";
  if (choice === "USE_SAVED_ACCOUNT" && !prompt.account) return "There is no saved account for this employer.";
  return null;
}

/**
 * The user's tap on the Workday account card. The tenant comes from the database, never from the browser, and the run
 * must be theirs and waiting on that prompt, or parked as prepared on it (then the choice waits for the reopened run).
 */
export async function approveWorkdayChoice(
  db: Db,
  redis: Redis,
  input: { userId: string; applicationId: string; choice: WorkdayChoice; keyring: VaultKeyring | null },
): Promise<WorkdayApproval> {
  const { userId, applicationId, choice, keyring } = input;
  const waiting = await getWorkdayPrompt(db, userId, applicationId);
  const prompt = waiting ?? (await getPreparedWorkdayPrompt(db, userId, applicationId));
  if (!prompt) return { ok: false, error: UNAVAILABLE };
  const error = refusal(prompt, choice, keyring);
  if (error) return { ok: false, error };
  if (waiting) {
    await sendRunSignal(redis, applicationId, {
      kind: choice, tenantHost: prompt.tenantHost, attempt: prompt.attempt, actor: "USER", userId, at: new Date().toISOString(),
    });
    return { ok: true };
  }
  // Stored before the application moves: without Redis nothing is reopened and the tap says so.
  try {
    await savePendingChoice(redis, userId, applicationId, prompt.tenantHost, choice);
  } catch {
    return { ok: false, error: "Couldn't save your choice. Try again." };
  }
  const app = await resumePrepared(db, userId, applicationId);
  if (!app) return { ok: false, error: UNAVAILABLE };
  return { ok: true, reopened: { id: app.id, attempt: app.attemptCount } };
}

/**
 * "I'll sign in myself" on a prepared application: it is reopened with no account choice. With accounts created
 * automatically, the answer is carried to that run so it creates none.
 */
export async function reopenForOwnSignIn(db: Db, redis: Redis, input: { userId: string; applicationId: string }): Promise<WorkdayApproval> {
  const { userId, applicationId } = input;
  const prompt = await getPreparedWorkdayPrompt(db, userId, applicationId);
  if (!prompt) return { ok: false, error: UNAVAILABLE };
  if ((await getWorkdayAutoCreate(db, userId)).enabled) {
    try {
      await savePendingChoice(redis, userId, applicationId, prompt.tenantHost, "OWN_SIGN_IN");
    } catch {
      return { ok: false, error: "Couldn't save your choice. Try again." };
    }
  } else {
    // An earlier tap's answer must not act now. Without Redis there is none to clear that could be read either.
    await clearPendingChoice(redis, userId, applicationId, prompt.tenantHost).catch(() => {});
  }
  const app = await resumePrepared(db, userId, applicationId);
  if (!app) return { ok: false, error: UNAVAILABLE };
  return { ok: true, reopened: { id: app.id, attempt: app.attemptCount } };
}

export interface WorkdayApprovalItem {
  tenantHost: string;
  company: string;
  /** The one application whose run will make the account. */
  applicationId: string;
  /** How many of the user's applications are waiting at this employer. */
  jobs: number;
}

/** Employers whose applications wait for an account ApplyOS may create: one line each, by name. A waiting run is chosen over a parked one. */
export async function listWorkdayApprovals(db: Db, userId: string): Promise<WorkdayApprovalItem[]> {
  const waiting = (await getReviewQueue(db, userId)).awaiting.filter((a) => a.reason === "WORKDAY_ACCOUNT");
  const parked = (await listPrepared(db, userId)).filter((p) => p.reason === "WORKDAY_ACCOUNT" && !p.postingClosed && !p.archived);
  const byTenant = new Map<string, WorkdayApprovalItem>();
  const add = (prompt: WorkdayPrompt | null, applicationId: string) => {
    // A saved account (to verify, or to sign in to) is not one to create.
    if (!prompt || prompt.account) return;
    const item = byTenant.get(prompt.tenantHost);
    if (item) item.jobs += 1;
    else byTenant.set(prompt.tenantHost, { tenantHost: prompt.tenantHost, company: prompt.company, applicationId, jobs: 1 });
  };
  for (const a of waiting) add(await getWorkdayPrompt(db, userId, a.id), a.id);
  for (const p of parked) add(await getPreparedWorkdayPrompt(db, userId, p.id), p.id);
  return [...byTenant.values()].sort((a, b) => a.company.localeCompare(b.company));
}

/**
 * One tap for several employers: the single card's path, once for each. The browser only names applications; those not
 * on the user's own list are ignored, and the tenant still comes from the database.
 */
export async function approveWorkdayAccounts(
  db: Db,
  redis: Redis,
  input: { userId: string; applicationIds: readonly string[]; keyring: VaultKeyring | null },
): Promise<{ approved: number; failed: number; reopened: Array<{ id: string; attempt: number }> }> {
  const { userId, keyring } = input;
  const ticked = new Set(input.applicationIds);
  const out = { approved: 0, failed: 0, reopened: [] as Array<{ id: string; attempt: number }> };
  for (const item of await listWorkdayApprovals(db, userId)) {
    if (!ticked.has(item.applicationId)) continue;
    const res = await approveWorkdayChoice(db, redis, { userId, applicationId: item.applicationId, choice: "CREATE_ACCOUNT", keyring });
    if (!res.ok) out.failed += 1;
    else out.approved += 1;
    if (res.reopened) out.reopened.push(res.reopened);
  }
  return out;
}
