/** Ops asks the worker to drain and waits for its answer. */
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { WORKER_DRAIN_KEY, WORKER_DRAINED_KEY, WORKER_DRAIN_TTL_S, type WorkerDrainRequest } from "./ops-protocol";

const POLL_MS = 500;

/** False when the worker did not answer in time (it is hung, or older than this code). */
export async function requestWorkerDrain(
  redis: Redis,
  o: { timeoutMs: number; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<boolean> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const request: WorkerDrainRequest = { id: randomUUID(), at: now() };
  await redis.set(WORKER_DRAIN_KEY, JSON.stringify(request), "EX", WORKER_DRAIN_TTL_S);
  const deadline = now() + o.timeoutMs;
  while (now() < deadline) {
    if ((await redis.get(WORKER_DRAINED_KEY)) === request.id) return true;
    await sleep(POLL_MS);
  }
  return false;
}

/** The update is over: a worker still drained restarts itself. */
export async function clearWorkerDrain(redis: Redis): Promise<void> {
  await redis.del(WORKER_DRAIN_KEY);
}
