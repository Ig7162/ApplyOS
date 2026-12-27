import type { Queue } from "bullmq";
import { z } from "zod";

/** Travels on the resume-tailor queue (same model, same daily cap) under its own job name. */
export const COMPANY_BRIEF_JOB = "company-brief";
export const companyBriefPayload = z.object({ userId: z.string().uuid(), applicationId: z.string().uuid() });

export async function enqueueCompanyBrief(queue: Queue, userId: string, applicationId: string) {
  return queue.add(COMPANY_BRIEF_JOB, companyBriefPayload.parse({ userId, applicationId }), {
    jobId: `brief-${applicationId}`,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}
