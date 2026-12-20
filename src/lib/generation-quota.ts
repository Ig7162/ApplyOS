export interface CounterRedis {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

/** Hourly per-user cap on model calls: every call costs money, so a bug or a loop must not run up a bill. */
export async function consumeGenerationQuota(
  redis: CounterRedis,
  userId: string,
  limitPerHour: number,
  nowMs: number = Date.now(),
): Promise<{ allowed: boolean; used: number }> {
  const key = `applyos:outreach-gen:${userId}:${Math.floor(nowMs / 3_600_000)}`;
  const used = await redis.incr(key);
  await redis.expire(key, 2 * 3600);
  return { allowed: used <= limitPerHour, used };
}
