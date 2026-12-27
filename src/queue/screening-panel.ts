import type { Queue } from "bullmq";
import { z } from "zod";

/** Travels on the resume-tailor queue (same model, same daily cap) under its own job name. */
export const SCREENING_PANEL_JOB = "screening-panel";
export const screeningPanelPayload = z.object({ userId: z.string().uuid(), applicationId: z.string().uuid() });

export async function enqueueScreeningPanel(queue: Queue, userId: string, applicationId: string) {
  return queue.add(SCREENING_PANEL_JOB, screeningPanelPayload.parse({ userId, applicationId }), {
    jobId: `screening-${applicationId}`,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}
