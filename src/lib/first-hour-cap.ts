/** First-hour mode's per-user daily limit, counted in Redis per UTC day. Fails closed. */

/** The part of an ioredis client this needs. */
export interface CounterStore {
  incr(key: string): Promise<number>;
  decr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

const KEEP_S = 2 * 24 * 60 * 60;
export const firstHourKey = (userId: string, now: Date) => `applyos:first-hour:${userId}:${now.toISOString().slice(0, 10)}`;

/** Takes one of today's places. False when the limit is reached or Redis cannot be asked. */
export async function reserveFirstHourSlot(store: CounterStore, userId: string, max: number, now: Date): Promise<boolean> {
  const key = firstHourKey(userId, now);
  try {
    const used = await store.incr(key);
    await store.expire(key, KEEP_S);
    if (used <= max) return true;
    await store.decr(key);
    return false;
  } catch {
    return false;
  }
}

/** Gives a place back when nothing was queued. A failure only leaves today's limit one lower. */
export async function returnFirstHourSlot(store: CounterStore, userId: string, now: Date): Promise<void> {
  try {
    await store.decr(firstHourKey(userId, now));
  } catch {
    // Nothing to do.
  }
}
