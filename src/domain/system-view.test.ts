import { describe, expect, it } from "vitest";
import { ago, checkName, mergeChecks, verdict, type SystemCheck } from "./system-view";

const check = (id: string, state: SystemCheck["state"], technical?: string): SystemCheck => ({
  id,
  state,
  summary: state,
  ...(technical ? { technical } : {}),
});

describe("system view", () => {
  it("shows the two worker checks and the two internet checks once each, keeping the worse state", () => {
    const rows = mergeChecks([check("worker", "ok", "healthy"), check("worker-heartbeat", "bad", "200s ago"), check("egress-proxy", "bad"), check("job-site", "ok")]);
    expect(rows.map((r) => [r.id, r.state])).toEqual([["worker", "bad"], ["egress-proxy", "bad"]]);
    expect(rows[0].technical).toBe("healthy · 200s ago");
  });

  it("gives one verdict", () => {
    expect(verdict([check("redis", "ok"), check("ai", "unknown")])).toBe("Everything that was checked is working");
    expect(verdict([check("redis", "bad")])).toBe("1 thing needs attention");
    expect(verdict([check("redis", "bad"), check("postgres", "bad")])).toBe("2 things need attention");
  });

  it("uses plain names and ages", () => {
    expect(checkName("postgres")).toBe("Database");
    expect(checkName("something-new")).toBe("something-new");
    expect(ago(0, 30_000)).toBe("just now");
    expect(ago(0, 5 * 60_000)).toBe("5 min ago");
    expect(ago(0, 3 * 3_600_000)).toBe("3 h ago");
  });
});
