import "server-only";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import { env } from "./env";
import { createRedis } from "./redis";
import { createRunQueue } from "@/queue/enqueue";

const g = globalThis as unknown as { applyosRedis?: Redis; applyosRunQueue?: Queue };

/** Non-blocking Redis connection for the Next app (signals, enqueue). One per process. */
export function getRedis(): Redis {
  g.applyosRedis ??= createRedis(env.REDIS_URL);
  return g.applyosRedis;
}

export function getRunQueue(): Queue {
  g.applyosRunQueue ??= createRunQueue(createRedis(env.REDIS_URL, { blocking: true }));
  return g.applyosRunQueue;
}
