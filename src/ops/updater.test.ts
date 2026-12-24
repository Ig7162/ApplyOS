import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import type { UpdateStatus } from "@/lib/ops-protocol";
import { decidePull, judgeUpdate, planFollowUps, type PullFacts } from "./update-plan";
import { createUpdater, type UpdaterDeps } from "./updater";

const facts: PullFacts = {
  enabled: true, branch: "claude/updates", dirty: false, localSha: "a", remoteSha: "b", isFastForward: true,
  badSha: null,
};

describe("decidePull", () => {
  it.each([
    [{}, "pull"],
    [{ enabled: false }, "none"],
    [{ branch: "main" }, "skip"],
    [{ branch: null }, "skip"],
    [{ dirty: true }, "skip"],
    [{ remoteSha: "a" }, "none"],
    [{ badSha: "b" }, "none"],
    [{ isFastForward: false }, "skip"],
  ] as const)("%o -> %s", (patch, kind) => {
    expect(decidePull({ ...facts, ...patch }).kind).toBe(kind);
  });
});

describe("planFollowUps", () => {
  it("maps changed files to actions", () => {
    expect(planFollowUps(["src/worker/index.ts"])).toEqual({ install: false, migrate: false, websiteRestart: false, manual: [] });
    expect(planFollowUps(["pnpm-lock.yaml", "drizzle/0010_x.sql"])).toMatchObject({ install: true, migrate: true, websiteRestart: true });
    expect(planFollowUps(["src/app/page.tsx"]).websiteRestart).toBe(true);
    expect(planFollowUps(["docker-compose.yml", "docker/browser-runner/Dockerfile"]).manual).toHaveLength(2);
  });
});

describe("judgeUpdate", () => {
  it("rolls back only what the update broke", () => {
    expect(judgeUpdate(true, false)).toBe("rollback");
    expect(judgeUpdate(false, false)).toBe("keep");
    expect(judgeUpdate(true, true)).toBe("keep");
  });
});

function setup(over: { healthyAfter?: boolean; dirty?: boolean; files?: string[]; drains?: boolean } = {}) {
  let head = "aaaaaaa1";
  let now = 0;
  const calls: string[] = [];
  const events: string[] = [];
  let status: UpdateStatus | null = null;
  let bad: string | null = null;
  const note = (name: string) => async () => void calls.push(name);
  const git = {
    branch: async () => "claude/updates",
    dirty: async () => over.dirty ?? false,
    head: async () => head,
    fetch: vi.fn(async () => "bbbbbbb2"),
    isAncestor: async () => true,
    changedFiles: async () => over.files ?? ["src/worker/index.ts"],
    fastForward: async (to: string) => void ((head = to), calls.push("ff")),
    resetHard: async (to: string) => void ((head = to), calls.push(`reset ${to}`)),
  };
  const deps: UpdaterDeps = {
    git,
    enabled: async () => true,
    pauseRuns: note("pause"),
    drainWorker: async () => (calls.push("drain"), over.drains ?? true),
    resumeRuns: note("resume"),
    hold: async (s) => void calls.push(`hold ${s}`),
    release: async (s) => void calls.push(`release ${s}`),
    writeBuildId: async (id) => void calls.push(`build ${id}`),
    install: note("install"),
    migrate: note("migrate"),
    restartServices: note("restartServices"),
    restartSelf: note("restartSelf"),
    healthy: async (build) => (build === null || head === "aaaaaaa1" ? true : (over.healthyAfter ?? true)),
    badCommit: async () => bad,
    markBadCommit: async (sha) => void (bad = sha),
    status: async () => status,
    saveStatus: async (s) => void (status = s),
    record: async (e) => void events.push(`${e.action}: ${e.result}`),
    now: () => now,
    sleep: async (ms) => void (now += ms),
    log: pino({ level: "silent" }),
  };
  return { updater: createUpdater(deps), calls, events, git, head: () => head, status: () => status };
}

describe("updater", () => {
  it("fast-forwards, reloads and resumes runs", async () => {
    const t = setup();
    await t.updater.tick();
    expect(t.head()).toBe("bbbbbbb2");
    expect(t.calls).toEqual(["pause", "drain", "hold ops", "hold all", "ff", "build git-bbbbbbb", "release all", "release ops", "resume"]);
    expect(t.status()).toMatchObject({ commit: "bbbbbbb2", lastResult: "updated to bbbbbbb", websiteRestartSince: null });
  });

  it("rolls back an update that breaks the stack and does not pull it again", async () => {
    const t = setup({ healthyAfter: false, files: ["package.json", "drizzle/0010.sql"] });
    await t.updater.tick();
    expect(t.head()).toBe("aaaaaaa1");
    expect(t.calls).toContain("reset aaaaaaa1");
    expect(t.calls).toContain("build git-aaaaaaa");
    expect(t.calls).not.toContain("restartSelf");
    expect(t.calls.at(-1)).toBe("resume");
    expect(t.events.join("\n")).toContain("rolled back bbbbbbb -> aaaaaaa (database migrations stay applied)");
    t.calls.length = 0;
    await t.updater.tick();
    expect(t.calls).toEqual([]);
  });

  it("drains instead of waiting for runs, and updates even when the worker does not answer", async () => {
    const t = setup({ drains: false });
    await t.updater.tick();
    expect(t.calls.slice(0, 4)).toEqual(["pause", "drain", "hold ops", "hold all"]);
    expect(t.head()).toBe("bbbbbbb2");
    expect(t.events).toContain("drain: the worker did not answer; updating anyway");
  });

  it("does nothing with local changes, and says so once", async () => {
    const t = setup({ dirty: true });
    await t.updater.tick();
    await t.updater.tick();
    expect(t.git.fetch).not.toHaveBeenCalled();
    expect(t.calls).toEqual([]);
    expect(t.events).toEqual(["check: skipped: local changes"]);
  });
});
