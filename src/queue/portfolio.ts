import type { Queue } from "bullmq";
import { z } from "zod";

/** Travels on the resume-tailor queue (same model, same daily cap) under its own job name. */
export const PORTFOLIO_POLISH_JOB = "portfolio-polish";
export const portfolioPolishPayload = z.object({ userId: z.string().uuid() });

export async function enqueuePortfolioPolish(queue: Queue, userId: string) {
  return queue.add(PORTFOLIO_POLISH_JOB, portfolioPolishPayload.parse({ userId }), {
    jobId: `portfolio-${userId}`,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}
