/**
 * After the user answers something in the web app: every prepared application of theirs that now has all it asked for
 * is queued again (db/returns.ts). Never fails the action that called it; the worker's sweep is the backstop.
 */
import { db } from "@/db";
import { sweepReturns } from "@/db/returns";
import { heartbeatKey } from "@/lib/redis";
import { reportKeyring } from "@/lib/report-keyring";
import { enqueueApplicationRun } from "@/queue/enqueue";

export async function returnAnswered(userId: string): Promise<number> {
  try {
    // Loaded here: it is server-only, and the actions that call this are also driven from tests without a queue.
    const { getRedis, getRunQueue } = await import("@/lib/queue-server");
    const redis = getRedis();
    const back = await sweepReturns(db, reportKeyring(), {
      userId, answered: true, busy: async (id) => (await redis.exists(heartbeatKey(id))) === 1,
    });
    for (const r of back) await enqueueApplicationRun(getRunQueue(), db, r.applicationId, r.attemptCount);
    return back.length;
  } catch {
    return 0;
  }
}
