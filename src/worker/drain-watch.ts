/** Answers a drain request from ops (lib/worker-drain.ts). The drained worker waits to be restarted. */
import type { Redis } from "ioredis";
import { parseStored, WORKER_DRAIN_KEY, WORKER_DRAINED_KEY, WORKER_DRAIN_TTL_S, workerDrainRequestSchema } from "@/lib/ops-protocol";

/** Once the request is gone, how long the supervisor has to restart a drained worker before it leaves by itself. */
export const DRAINED_EXIT_AFTER_MS = 15_000;

export function createDrainWatch(d: {
  redis: Redis;
  /** When this process started: a request made before that was meant for the one it replaced. */
  bootAt: number;
  drain(): Promise<unknown>;
  exit(): void;
  now?: () => number;
}) {
  const now = d.now ?? Date.now;
  let drained = false;
  let answered: string | null = null;
  let goneSince: number | null = null;
  return async function tick(): Promise<void> {
    const request = parseStored(workerDrainRequestSchema, await d.redis.get(WORKER_DRAIN_KEY));
    if (request && request.at >= d.bootAt) {
      goneSince = null;
      if (answered === request.id) return;
      answered = request.id;
      await d.drain();
      drained = true;
      await d.redis.set(WORKER_DRAINED_KEY, request.id, "EX", WORKER_DRAIN_TTL_S);
    } else if (drained) {
      goneSince ??= now();
      if (now() - goneSince >= DRAINED_EXIT_AFTER_MS) d.exit();
    }
  };
}
