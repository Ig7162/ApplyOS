import type { Queue } from "bullmq";
import { z } from "zod";
import { MAIL_TEST_JOB } from "./names";

export const mailTestPayload = z.object({ userId: z.string().uuid() });

/** One pending test per user; the result is the connection's status, never anything from the server. */
export async function enqueueMailTest(queue: Queue, userId: string) {
  await queue.add(MAIL_TEST_JOB, mailTestPayload.parse({ userId }), { jobId: `${MAIL_TEST_JOB}-${userId}`, attempts: 1, removeOnComplete: true, removeOnFail: true });
}
