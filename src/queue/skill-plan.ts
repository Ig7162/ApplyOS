import type { Queue } from "bullmq";
import { z } from "zod";

/** Travels on the resume-tailor queue (same model, same daily cap) under its own job name. */
export const SKILL_PLAN_JOB = "skill-plan";
export const skillPlanPayload = z.object({ userId: z.string().uuid(), planId: z.string().uuid() });

export async function enqueueSkillPlan(queue: Queue, userId: string, planId: string) {
  return queue.add(SKILL_PLAN_JOB, skillPlanPayload.parse({ userId, planId }), {
    jobId: `skill-plan-${planId}`,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}
