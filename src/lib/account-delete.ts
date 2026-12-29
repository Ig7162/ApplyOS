import type { Redis } from "ioredis";
import { deleteUserData, isOnlyUser, liveApplicationIds } from "@/db/account-data";
import type { Db } from "@/db/application-transitions";
import { enforceCancelFallback, requestRunCancel } from "@/db/run-cancel";
import { logger } from "./logger";
import { isOpsAdmin } from "./ops-access";
import { checkPasswordAgain } from "./password-check";
import type { UserFiles } from "./storage";

/** Deleting an account needs its email typed and the ApplyOS password again. It cannot be undone. */

export type DeleteAccountResult = { ok: true } | { ok: false; error: string };

/** Whether a key belongs to this user or one of their applications. Ids are whole parts of the key. */
export const isUsersKey = (key: string, ids: ReadonlySet<string>): boolean => key.startsWith("applyos:") && key.split(":").some((part) => ids.has(part));

/** Cached texts, counters and run signals. SCAN, not KEYS: the server keeps answering meanwhile. */
export async function deleteUserKeys(redis: Pick<Redis, "scan" | "del">, ids: ReadonlySet<string>): Promise<void> {
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", "applyos:*", "COUNT", 500);
    const mine = keys.filter((key) => isUsersKey(key, ids));
    if (mine.length > 0) await redis.del(...mine);
    cursor = next;
  } while (cursor !== "0");
}

export async function deleteAccount(input: {
  db: Db;
  redis: Redis;
  files: UserFiles;
  /** From verifySession(). */
  user: { userId: string; email: string };
  typedEmail: string;
  password: string;
  verify(password: string): Promise<boolean>;
}): Promise<DeleteAccountResult> {
  const { db, redis, files, user } = input;
  const { userId } = user;
  if (input.typedEmail.trim().toLowerCase() !== user.email.trim().toLowerCase()) return { ok: false, error: "That isn't this account's email." };
  // The rights over the server would pass to the next account, or to whoever signs up with the email.
  if ((await isOpsAdmin(db, user)) && !(await isOnlyUser(db, userId))) {
    return { ok: false, error: "This account looks after the server for the other people on it, so it can't be deleted here." };
  }
  const check = await checkPasswordAgain({ redis, key: `applyos:delete-account:${userId}`, password: input.password, verify: input.verify });
  if (!check.ok) return check;

  for (const id of await liveApplicationIds(db, userId)) {
    if (!(await enforceCancelFallback(db, redis, userId, id))) await requestRunCancel(db, redis, userId, id);
  }
  const result = await deleteUserData(db, userId, () => files.deleteUser(userId));
  if (!result.deleted) {
    return { ok: false, error: `Nothing is deleted yet. ApplyOS is stopping ${result.live === 1 ? "a job" : `${result.live} jobs`} it was filling. Wait a minute, then try again.` };
  }

  // The account is gone. What is left are caches that expire by themselves and a file written in the same moment.
  const ids = new Set([userId, ...result.applicationIds]);
  await Promise.all([deleteUserKeys(redis, ids), files.deleteUser(userId)]).catch((err: unknown) => {
    logger.warn({ errName: err instanceof Error ? err.name : "unknown" }, "account deleted; some cached data is left to expire");
  });
  logger.info({ applications: result.applicationIds.length }, "account deleted");
  return { ok: true };
}
