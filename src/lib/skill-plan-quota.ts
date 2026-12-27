import type { CounterRedis } from "./generation-quota";

export const PLANS_PER_DAY = 10;

/** Model-written plans per user per UTC day. Throws when Redis is down, so the caller fails closed. */
export async function consumeSkillPlanQuota(redis: CounterRedis, userId: string, nowMs: number = Date.now()): Promise<boolean> {
  const key = `applyos:skill-plan:${userId}:${Math.floor(nowMs / 86_400_000)}`;
  const used = await redis.incr(key);
  await redis.expire(key, 2 * 86_400);
  return used <= PLANS_PER_DAY;
}
