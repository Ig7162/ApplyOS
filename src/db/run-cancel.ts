import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import { TransitionConflictError, transitionApplication, type Db } from "@/db/application-transitions";
import { applications } from "@/db/schema";
import { isLive } from "@/domain/application-status";
import { APP_STATUS_CHANNEL, cancelRequestKey, heartbeatKey } from "@/lib/redis";
import { sendRunSignal } from "@/queue/enqueue";

/** How long the worker gets to act on a cancel before the web app records it itself. */
export const CANCEL_FALLBACK_MS = 20_000;
const CANCEL_REQUEST_TTL_S = 60 * 60;

async function ownedRun(db: Db, userId: string, id: string) {
  const [row] = await db
    .select({ status: applications.status, attempt: applications.attemptCount })
    .from(applications)
    .where(and(eq(applications.id, id), eq(applications.userId, userId)))
    .limit(1);
  return row ?? null;
}

/**
 * Moves a live run of this attempt to FAILED(CANCELLED). Idempotent: does nothing once the run has left the live
 * statuses. Retries once because the worker may flip RUNNING <-> AWAITING_HUMAN between the read and the update.
 * The worker sees the status change and tears the runner down (the reaper does if the worker is gone).
 */
async function failAsCancelled(db: Db, redis: Redis, userId: string, id: string, attempt: number): Promise<void> {
  for (let tries = 0; tries < 2; tries++) {
    const run = await ownedRun(db, userId, id);
    if (!run || run.attempt !== attempt || !isLive(run.status)) return;
    try {
      await transitionApplication(db, {
        id, from: run.status, to: "FAILED", actor: "USER", expectedAttempt: attempt,
        failureCode: "CANCELLED", failureReason: "Cancelled by user",
        onCommitted: async (a) => {
          await redis.publish(APP_STATUS_CHANNEL, JSON.stringify({ id: a.id, status: a.status, attempt: a.attemptCount }));
        },
      });
      return;
    } catch (e) {
      if (!(e instanceof TransitionConflictError)) throw e;
    }
  }
}

/**
 * Asks the worker to cancel a live run and returns at once. With no heartbeat no worker would ever act, so the run is
 * failed here. Returns false when the run is not yours or not live.
 */
export async function requestRunCancel(db: Db, redis: Redis, userId: string, id: string, now = Date.now()): Promise<boolean> {
  const run = await ownedRun(db, userId, id);
  if (!run || !isLive(run.status)) return false;
  // NX: repeated clicks must not push the fallback deadline back.
  await redis.set(cancelRequestKey(id, run.attempt), String(now), "EX", CANCEL_REQUEST_TTL_S, "NX");
  await sendRunSignal(redis, id, { kind: "CANCEL", attempt: run.attempt, actor: "USER", userId, at: new Date(now).toISOString() });
  if ((await redis.exists(heartbeatKey(id))) === 0) await failAsCancelled(db, redis, userId, id, run.attempt);
  return true;
}

/**
 * Called from the status poll. True while a cancel is pending; once it is older than CANCEL_FALLBACK_MS the run is
 * failed here instead of waiting any longer for the worker.
 */
export async function enforceCancelFallback(db: Db, redis: Redis, userId: string, id: string, now = Date.now()): Promise<boolean> {
  const run = await ownedRun(db, userId, id);
  if (!run || !isLive(run.status)) return false;
  const at = await redis.get(cancelRequestKey(id, run.attempt));
  if (at === null) return false;
  if (now - Number(at) >= CANCEL_FALLBACK_MS) await failAsCancelled(db, redis, userId, id, run.attempt);
  return true;
}
