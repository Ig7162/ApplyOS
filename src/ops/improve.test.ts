import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { GithubError, type GithubClient } from "@/lib/github";
import type { ImproveState } from "@/lib/improvement-status";
import { createImproveJob, parseImproveEnv, RETRY_AFTER_MS, type ImproveDeps } from "./improve";

const digest = { text: "DIGEST-BODY", empty: false, issues: 2 };

function setup(over: Partial<ImproveDeps> = {}) {
  let now = new Date(2026, 11, 23, 3, 29);
  let state: ImproveState | null = null;
  const lines: string[] = [];
  const events: string[] = [];
  const upsertIssue = vi.fn<GithubClient["upsertIssue"]>(async () => ({ number: 5, created: true, labelled: true }));
  const build = vi.fn(async () => digest);
  const job = createImproveJob({
    enabled: true,
    hour: 3,
    now: () => now,
    loadState: async () => state,
    saveState: async (s) => void (state = s),
    build,
    github: { upsertIssue, countOpenFixPulls: async () => 0 },
    record: async (e) => void events.push(e.result),
    log: pino({}, { write: (l: string) => void lines.push(l) }),
    ...over,
  });
  const at = (day: number, hour: number, minute: number) => {
    now = new Date(2026, 11, day, hour, minute);
    return job.tick();
  };
  return { at, upsertIssue, build, lines, events, state: () => state };
}

describe("nightly job", () => {
  it("runs once a day at HH:30 local, and catches up after sleeping through it", async () => {
    const t = setup();
    await t.at(23, 3, 29);
    expect(t.build).not.toHaveBeenCalled();
    await t.at(23, 3, 30);
    await t.at(23, 3, 31);
    await t.at(23, 23, 0);
    expect(t.upsertIssue).toHaveBeenCalledTimes(1);
    expect(t.upsertIssue.mock.calls[0]?.[0]).toBe("ApplyOS digest 2026-12-23");
    await t.at(24, 2, 0);
    expect(t.upsertIssue).toHaveBeenCalledTimes(1);
    await t.at(24, 9, 0);
    expect(t.upsertIssue).toHaveBeenCalledTimes(2);
  });

  it("does nothing when off, and opens no issue on a quiet day", async () => {
    const off = setup({ enabled: false });
    await off.at(23, 4, 0);
    expect(off.build).not.toHaveBeenCalled();
    expect(off.state()?.enabled).toBe(false);
    const quiet = setup({ build: async () => ({ text: "", empty: true, issues: 0 }) });
    await quiet.at(23, 4, 0);
    expect(quiet.upsertIssue).not.toHaveBeenCalled();
    expect(quiet.events).toEqual(["nothing to report"]);
  });

  it("retries a failure after 30 minutes, three times at most, without logging the body", async () => {
    const upsertIssue = vi.fn(async () => Promise.reject(new GithubError(502)));
    const t = setup({ github: { upsertIssue, countOpenFixPulls: async () => 0 } });
    await t.at(23, 3, 30);
    await t.at(23, 3, 40);
    expect(upsertIssue).toHaveBeenCalledTimes(1);
    for (let i = 1; i <= 5; i++) await t.at(23, 3, 30 + (i * RETRY_AFTER_MS) / 60_000);
    expect(upsertIssue).toHaveBeenCalledTimes(3);
    expect(t.events.at(-1)).toBe("failed (GitHub 502)");
    expect(t.lines.join("")).not.toContain("DIGEST-BODY");
  });

  it("reads its settings, falling back on a bad hour", () => {
    expect(parseImproveEnv({})).toEqual({ enabled: false, hour: 3, token: "", repo: "" });
    expect(parseImproveEnv({ IMPROVE_DIGEST_ENABLED: "true", IMPROVE_DIGEST_HOUR: "" })).toMatchObject({ enabled: true, hour: 3 });
    expect(parseImproveEnv({ IMPROVE_DIGEST_HOUR: "0" }).hour).toBe(0);
    expect(parseImproveEnv({ IMPROVE_DIGEST_HOUR: "99" }).hour).toBe(3);
  });
});
