import { describe, expect, it } from "vitest";
import { consumeGenerationQuota, type CounterRedis } from "./generation-quota";

function fakeRedis(): CounterRedis & { ttl: Map<string, number> } {
  const counts = new Map<string, number>();
  const ttl = new Map<string, number>();
  return {
    ttl,
    async incr(key) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return counts.get(key) ?? 0;
    },
    async expire(key, seconds) {
      ttl.set(key, seconds);
    },
  };
}

describe("consumeGenerationQuota", () => {
  const hour = 3_600_000;

  it("allows up to the limit, then refuses", async () => {
    const redis = fakeRedis();
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push((await consumeGenerationQuota(redis, "u1", 3, hour)).allowed);
    expect(results).toEqual([true, true, true, false]);
  });

  it("counts per user and resets each hour", async () => {
    const redis = fakeRedis();
    await consumeGenerationQuota(redis, "u1", 1, hour);
    expect((await consumeGenerationQuota(redis, "u2", 1, hour)).allowed).toBe(true);
    expect((await consumeGenerationQuota(redis, "u1", 1, hour)).allowed).toBe(false);
    expect((await consumeGenerationQuota(redis, "u1", 1, 2 * hour)).allowed).toBe(true);
  });

  it("always sets an expiry so a counter cannot live forever", async () => {
    const redis = fakeRedis();
    await consumeGenerationQuota(redis, "u1", 5, hour);
    expect([...redis.ttl.values()]).toEqual([7200]);
  });
});
