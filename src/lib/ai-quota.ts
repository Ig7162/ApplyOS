import type { CounterRedis } from "./generation-quota";

const TTL_S = 2 * 24 * 3600;

/** What a call is for. Filling a form is what the user waits on, so part of the day is kept for it. */
export type AiUse = "FORM" | "OTHER";

/** The share of the daily cap that tailored resumes, letters, briefs and the like may use between them. */
export const OTHER_SHARE = 0.6;

/** Per-user daily cap on AI requests (UTC day). Requests are also counted per provider. */
export async function consumeDailyAiCall(redis: CounterRedis, userId: string, provider: string, limit: number, nowMs: number, use: AiUse = "OTHER"): Promise<boolean> {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const total = `applyos:ai:${userId}:${day}`;
  if (use === "OTHER") {
    // Counted on its own first: a call turned away here takes nothing from the forms' part.
    const others = await redis.incr(`${total}:other`);
    await redis.expire(`${total}:other`, TTL_S);
    if (others > Math.max(1, Math.floor(limit * OTHER_SHARE))) return false;
  }
  const used = await redis.incr(total);
  await redis.expire(total, TTL_S);
  if (used > limit) return false;
  await redis.incr(`${total}:${provider}`);
  await redis.expire(`${total}:${provider}`, TTL_S);
  return true;
}
