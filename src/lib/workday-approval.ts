import type { Redis } from "ioredis";
import type { Db } from "@/db/application-transitions";
import { getWorkdayPrompt } from "@/db/workday-accounts";
import type { WorkdayChoice } from "@/domain/workday-account";
import { sendRunSignal } from "@/queue/enqueue";
import type { VaultKeyring } from "./workday-crypto";

/**
 * The user's tap on the Workday account card. The tenant comes from the database, never from the browser, and the run
 * must be theirs and waiting on that prompt.
 */
export async function approveWorkdayChoice(
  db: Db,
  redis: Redis,
  input: { userId: string; applicationId: string; choice: WorkdayChoice; keyring: VaultKeyring | null },
): Promise<{ ok: boolean; error?: string }> {
  const { userId, applicationId, choice, keyring } = input;
  const prompt = await getWorkdayPrompt(db, userId, applicationId);
  if (!prompt) return { ok: false, error: "That action isn't available in the current state." };
  if (!keyring) return { ok: false, error: "VAULT_ENCRYPTION_KEY is not set on the server, so ApplyOS can't keep a password." };
  if (choice === "CREATE_ACCOUNT" && prompt.account) return { ok: false, error: "ApplyOS already has an account saved for this employer." };
  if (choice === "USE_SAVED_ACCOUNT" && !prompt.account) return { ok: false, error: "There is no saved account for this employer." };
  await sendRunSignal(redis, applicationId, {
    kind: choice, tenantHost: prompt.tenantHost, attempt: prompt.attempt, actor: "USER", userId, at: new Date().toISOString(),
  });
  return { ok: true };
}
