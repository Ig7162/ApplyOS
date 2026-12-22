import type { CounterRedis } from "./generation-quota";

const TTL_S = 2 * 24 * 3600;

/** Per-user daily cap on AI requests (UTC day). Requests are also counted per provider. */
export async function consumeDailyAiCall(redis: CounterRedis, userId: string, provider: string, limit: number, nowMs: number): Promise<boolean> {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const total = `applyos:ai:${userId}:${day}`;
  const used = await redis.incr(total);
  await redis.expire(total, TTL_S);
  if (used > limit) return false;
  await redis.incr(`${total}:${provider}`);
  await redis.expire(`${total}:${provider}`, TTL_S);
  return true;
}
