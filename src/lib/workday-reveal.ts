import type { Redis } from "ioredis";
import type { Db } from "@/db/application-transitions";
import { markWorkdayPasswordSeen, readWorkdayPassword } from "@/db/workday-accounts";
import type { VaultKeyring } from "./workday-crypto";

/** Showing a saved password needs the ApplyOS password again, every time. */

export const REVEAL_MAX_TRIES = 5;
export const REVEAL_WINDOW_S = 15 * 60;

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
  const key = `applyos:workday-reveal:${userId}`;
  // Counted before checking, so parallel guesses cannot slip through. Redis down = nothing is shown.
  const tries = await redis.incr(key);
  if (tries === 1) await redis.expire(key, REVEAL_WINDOW_S);
  if (tries > REVEAL_MAX_TRIES) return { ok: false, error: "Too many tries. Wait 15 minutes." };
  const right = await input.verify(input.applyosPassword).catch(() => false);
  if (!right) return { ok: false, error: "That isn't your ApplyOS password." };
  await redis.del(key);
  const password = await readWorkdayPassword(db, userId, accountId, keyring);
  if (password === null) return { ok: false, error: "This password can't be read. Check VAULT_ENCRYPTION_KEY, or reset it on Workday." };
  await markWorkdayPasswordSeen(db, userId, accountId);
  return { ok: true, password };
}
