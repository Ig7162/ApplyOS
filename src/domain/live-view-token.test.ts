import { describe, expect, it } from "vitest";
import { generateLiveViewToken, hashLiveViewToken, liveViewTokenExpiry, LIVE_VIEW_TOKEN_TTL_MS } from "./live-view-token";

describe("live view token", () => {
  it("is random, url-safe and hashes to 64 hex chars", () => {
    const a = generateLiveViewToken(), b = generateLiveViewToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashLiveViewToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashLiveViewToken(a)).not.toContain(a);
  });
  it("expires after the TTL", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    expect(liveViewTokenExpiry(now).getTime() - now.getTime()).toBe(LIVE_VIEW_TOKEN_TTL_MS);
  });
});
