import type { Redis } from "ioredis";
import type { Db } from "@/db/application-transitions";
import { resumePrepared } from "@/db/prepared";
import { getPreparedWorkdayPrompt, getWorkdayPrompt, type WorkdayPrompt } from "@/db/workday-accounts";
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

/** "I'll sign in myself" on a prepared application: it is simply reopened, with no choice carried over. */
export async function reopenForOwnSignIn(db: Db, redis: Redis, input: { userId: string; applicationId: string }): Promise<WorkdayApproval> {
  const { userId, applicationId } = input;
  const prompt = await getPreparedWorkdayPrompt(db, userId, applicationId);
  if (!prompt) return { ok: false, error: UNAVAILABLE };
  // An earlier tap's answer must not act now. Without Redis there is none to clear that could be read either.
  await clearPendingChoice(redis, userId, applicationId, prompt.tenantHost).catch(() => {});
  const app = await resumePrepared(db, userId, applicationId);
  if (!app) return { ok: false, error: UNAVAILABLE };
  return { ok: true, reopened: { id: app.id, attempt: app.attemptCount } };
}
