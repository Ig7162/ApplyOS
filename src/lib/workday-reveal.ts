import type { Redis } from "ioredis";
import type { Db } from "@/db/application-transitions";
import { markWorkdayPasswordSeen, readWorkdayPassword } from "@/db/workday-accounts";
import { checkPasswordAgain, PASSWORD_MAX_TRIES } from "./password-check";
import type { VaultKeyring } from "./workday-crypto";

/** Showing a saved password needs the ApplyOS password again, every time. */

export const REVEAL_MAX_TRIES = PASSWORD_MAX_TRIES;

export type RevealResult = { ok: true; password: string } | { ok: false; error: string };

export async function revealWorkdayPassword(input: {
  db: Db;
  redis: Pick<Redis, "incr" | "expire" | "del">;
  userId: string;
  accountId: string;
  applyosPassword: string;
  /** Resolves false (or throws) for a wrong password. */
  verify(password: string): Promise<boolean>;
  keyring: VaultKeyring | null;
}): Promise<RevealResult> {
  const { db, redis, userId, accountId, keyring } = input;
  const check = await checkPasswordAgain({ redis, key: `applyos:workday-reveal:${userId}`, password: input.applyosPassword, verify: input.verify });
  if (!check.ok) return check;
  const password = await readWorkdayPassword(db, userId, accountId, keyring);
  if (password === null) return { ok: false, error: "This password can't be read. Check VAULT_ENCRYPTION_KEY, or reset it on the site." };
  await markWorkdayPasswordSeen(db, userId, accountId);
  return { ok: true, password };
}
