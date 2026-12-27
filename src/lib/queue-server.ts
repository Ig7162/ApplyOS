import "server-only";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import { env } from "./env";
import { createRedis } from "./redis";
import { createJobFeedQueue, createJobSyncQueue, createOutreachQueue, createReferralDraftQueue, createResumeTailorQueue, createRunQueue } from "@/queue/enqueue";

const g = globalThis as unknown as { applyosRedis?: Redis; applyosRunQueue?: Queue; applyosOutreachQueue?: Queue; applyosJobSyncQueue?: Queue; applyosTailorQueue?: Queue; applyosJobFeedQueue?: Queue; applyosReferralQueue?: Queue };

/** Non-blocking Redis connection for the Next app (signals, enqueue). One per process. */
export function getRedis(): Redis {
  g.applyosRedis ??= createRedis(env.REDIS_URL);
  return g.applyosRedis;
}

export function getRunQueue(): Queue {
  g.applyosRunQueue ??= createRunQueue(createRedis(env.REDIS_URL, { blocking: true }));
  return g.applyosRunQueue;
}

export function getOutreachQueue(): Queue {
  g.applyosOutreachQueue ??= createOutreachQueue(createRedis(env.REDIS_URL, { blocking: true }));
  return g.applyosOutreachQueue;
}

export function getJobSyncQueue(): Queue {
  g.applyosJobSyncQueue ??= createJobSyncQueue(createRedis(env.REDIS_URL, { blocking: true }));
  return g.applyosJobSyncQueue;
}

export function getResumeTailorQueue(): Queue {
  g.applyosTailorQueue ??= createResumeTailorQueue(createRedis(env.REDIS_URL, { blocking: true }));
  return g.applyosTailorQueue;
}

export function getJobFeedQueue(): Queue {
  g.applyosJobFeedQueue ??= createJobFeedQueue(createRedis(env.REDIS_URL, { blocking: true }));
  return g.applyosJobFeedQueue;
}

export function getReferralDraftQueue(): Queue {
  g.applyosReferralQueue ??= createReferralDraftQueue(createRedis(env.REDIS_URL, { blocking: true }));
  return g.applyosReferralQueue;
}
