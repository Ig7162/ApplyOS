import type { Redis } from "ioredis";

/** Asking for the ApplyOS password again before something sensitive: five tries, then a wait. */

export const PASSWORD_MAX_TRIES = 5;
export const PASSWORD_WINDOW_S = 15 * 60;

export type PasswordCheck = { ok: true } | { ok: false; error: string };

export async function checkPasswordAgain(input: {
  redis: Pick<Redis, "incr" | "expire" | "del">;
  /** Counts the tries; one per user and purpose. */
  key: string;
  password: string;
  /** Resolves false (or throws) for a wrong password. */
  verify(password: string): Promise<boolean>;
}): Promise<PasswordCheck> {
  const { redis, key } = input;
  // Counted before checking, so parallel guesses cannot slip through. Redis down = the check throws and nothing happens.
  const tries = await redis.incr(key);
  if (tries === 1) await redis.expire(key, PASSWORD_WINDOW_S);
  if (tries > PASSWORD_MAX_TRIES) return { ok: false, error: "Too many tries. Wait 15 minutes." };
  const right = await input.verify(input.password).catch(() => false);
  if (!right) return { ok: false, error: "That isn't your ApplyOS password." };
  await redis.del(key);
  return { ok: true };
}
