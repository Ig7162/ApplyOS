import type { Queue } from "bullmq";
import { z } from "zod";

/** Travels on the resume-tailor queue (same model, same daily AI cap) under its own job name. No text in the job. */
export const COVER_LETTER_JOB = "cover-letter";
export const coverLetterPayload = z.object({ userId: z.string().uuid(), applicationId: z.string().uuid(), rewrite: z.boolean().default(false) });

export async function enqueueCoverLetter(queue: Queue, userId: string, applicationId: string, rewrite = false) {
  return queue.add(COVER_LETTER_JOB, coverLetterPayload.parse({ userId, applicationId, rewrite }), {
    jobId: `cover-${applicationId}`,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}
