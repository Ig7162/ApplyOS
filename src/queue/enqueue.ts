import { Queue } from "bullmq";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import { applications } from "@/db/schema";
import type { Db } from "@/db/application-transitions";
import { signalsStreamKey } from "@/lib/redis";
import { QUEUE_APPLICATION_RUN } from "./names";
import { applicationRunPayload } from "./payloads";
import { runSignal, SIGNAL_STREAM_MAXLEN, SIGNAL_STREAM_TTL_SECONDS, type RunSignal } from "./signals";

export function createRunQueue(connection: Redis) {
  return new Queue(QUEUE_APPLICATION_RUN, { connection });
}

/**
 * jobId = application id so a job can never be enqueued twice concurrently.
 * attempts: 1 -- never auto-retry a run (could double-submit). Jobs are removed on finish so a user retry can re-enqueue.
 */
export async function enqueueApplicationRun(queue: Queue, db: Db, applicationId: string, attempt: number) {
  const payload = applicationRunPayload.parse({ applicationId, attempt });
  const job = await queue.add("run", payload, {
    jobId: applicationId,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
  await db.update(applications).set({ bullmqJobId: job.id ?? applicationId }).where(eq(applications.id, applicationId));
  return job;
}

export async function sendRunSignal(redis: Redis, applicationId: string, signal: RunSignal) {
  const parsed = runSignal.parse(signal);
  const key = signalsStreamKey(applicationId);
  await redis.xadd(key, "MAXLEN", "~", SIGNAL_STREAM_MAXLEN, "*", "data", JSON.stringify(parsed));
  await redis.expire(key, SIGNAL_STREAM_TTL_SECONDS);
}
