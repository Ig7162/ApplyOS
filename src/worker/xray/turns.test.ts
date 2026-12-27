/**
 * Form reads and runs sharing one runner, on a fake clock: the real run processor and the real look processor, with a
 * small stand-in for BullMQ (run queue concurrency 1, as with MAX_RUNNERS=1).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { DelayedError } from "bullmq";
import { eq, inArray } from "drizzle-orm";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applications, batchCanaries, formXrays } from "@/db/schema";
import { createLookTurns, LOOK_HOLD_MS } from "@/domain/look-turns";
import { XRAY_PENDING_MAX_MS } from "@/domain/xray";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { DockerClient, ManagedContainer } from "../docker/client";
import type { FormFiller } from "../automation/types";
import { loadWorkerEnv } from "../env";
import { processApplicationRun, type RunDeps } from "../processors/application-run";
import type { LookResult } from "./look";
import { processXrayLook, type XrayDeps } from "./processor";

const PORT = 7300 + Math.floor(Math.random() * 400);
const T0 = Date.parse("2026-12-26T17:53:00Z");
const MIN = 60_000;
const RUN_MS = 5 * MIN;

let redisProc: ChildProcess;
let redis: Redis;
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;

beforeAll(async () => {
  redisProc = spawn("redis-server", ["--port", String(PORT), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  redis = new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null, retryStrategy: () => 100 });
  await redis.ping();
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => {
  redis.disconnect();
  redisProc.kill("SIGTERM");
  await ctx.close();
});
beforeEach(async () => {
  await db.delete(formXrays);
  await db.delete(batchCanaries);
  await db.update(applications).set({ status: "FAILED", failureCode: "CANCELLED", failureReason: "test", containerId: null, runnerHost: null, vncWsPort: null }).where(inArray(applications.status, ["QUEUED", "RUNNING", "AWAITING_HUMAN"]));
  await redis.flushall();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => void vi.useRealTimers());

const env = loadWorkerEnv({
  DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32), MAX_RUNNERS: "1", MAX_ACTIVE_RUNS: "1",
} as never);

interface Job { id: string; name: string; wakeAt: number; done: boolean }
interface Holding { job: Job; endsAt: number; finish(): Promise<void> }
interface Event { at: number; what: "run" | "look"; name: string }

async function simulate(plan: { runs: number; looks: number; lookMs: number; deadLooks?: boolean; fastLaneAt?: number; lines?: string[] }) {
  const containers: ManagedContainer[] = [];
  let seq = 0;
  const docker: DockerClient = {
    createAndStart: async (spec) => {
      const id = `c${++seq}`;
      const labels = (spec as { Labels: Record<string, string> }).Labels;
      containers.push({ id, name: id, appId: labels["applyos.app_id"] ?? null, attempt: null, workerHost: "local", deadline: new Date(Date.now() + 60 * MIN), state: "running" });
      return id;
    },
    waitHealthy: async () => {},
    inspectRunner: async () => ({ status: "running", exitCode: null, oomKilled: false, logTail: "" }),
    runnerAddress: async () => "172.30.0.5",
    stopAndRemove: async (id) => void containers.splice(containers.findIndex((c) => c.id === id), 1),
    forceRemove: async () => {},
    listManaged: async () => [...containers],
  };
  const events: Event[] = [];
  const runs: Job[] = [];
  const looks: Job[] = [];
  const turns = createLookTurns();
  const log = pino({ level: "info" }, { write: (line: string) => void plan.lines?.push(line) });

  const add = async (name: string, over: Record<string, unknown> = {}) => {
    const n = `${name}-${Math.random()}`;
    const seeded = await seedApplication(db, { jobUrl: `https://jobs.lever.co/acme/${n}`, jobUrlNormalized: `jobs.lever.co/acme/${n}`, queuedAt: new Date(), ...over });
    runs.push({ id: seeded.app.id, name, wakeAt: Date.now(), done: false });
    return seeded;
  };
  // The ordinary ones were queued earlier and already have their form read (or never needed it).
  for (let i = 1; i <= plan.runs; i++) {
    const s = await add(`run${i}`);
    await db.insert(formXrays).values({ applicationId: s.app.id, userId: s.user.id, state: "DONE", coverage: "complete", releasedAt: new Date() });
  }
  for (let i = 1; i <= plan.looks; i++) {
    const s = await add(`new${i}`);
    await db.insert(formXrays).values({ applicationId: s.app.id, userId: s.user.id, requestedAt: new Date() });
    looks.push({ id: s.app.id, name: `new${i}`, wakeAt: Date.now(), done: false });
  }

  /** Starts a processor and returns once it has either finished or is holding the runner. */
  async function start(job: Job, what: "run" | "look", ms: number): Promise<Holding | null> {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<"holding">((r) => (held = () => r("holding")));
    const enter = () => {
      events.push({ at: Date.now(), what, name: job.name });
      held();
    };
    const bull = { data: { applicationId: job.id, attempt: 0 }, moveToDelayed: async (at: number) => void (job.wakeAt = at) } as never;
    let task: Promise<void>;
    if (what === "look") {
      const d: XrayDeps = {
        db, redis, docker, env, seccompProfileJson: "{}", connectBrowser: async () => ({ page: async () => ({}) as never, close: async () => {} }),
        aiOn: false, keyring: null, dailyLimit: 40, log, wakeRun: async (id) => void runs.forEach((r) => (r.id === id ? (r.wakeAt = Date.now()) : undefined)),
        draining: () => false, shutdown: new AbortController().signal, turns,
        look: async (): Promise<LookResult> => {
          enter();
          await gate;
          return { coverage: "complete", code: null, questions: [] };
        },
      };
      task = processXrayLook(bull, "t", d);
    } else {
      const filler: FormFiller = {
        matches: () => true,
        run: async function* () {
          enter();
          await gate;
          throw new Error("over");
        },
      };
      const d: RunDeps = {
        db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }), docker, env, seccompProfileJson: "{}", filler,
        loadResume: async () => null, connectBrowser: async () => ({ page: async () => ({}) as never, close: async () => {} }), log, active: new Map(),
        turns, xray: { keyring: null, enqueueLook: async () => {} },
      };
      task = processApplicationRun(bull, "t", d);
    }
    const settled = task.then(() => "done" as const, (e: unknown) => (e instanceof DelayedError ? ("delayed" as const) : Promise.reject(e)));
    const first = await Promise.race([holding, settled]);
    if (first !== "holding") {
      if (first === "done") job.done = true;
      return null;
    }
    return {
      job,
      endsAt: Date.now() + ms,
      finish: async () => {
        if (what === "run") {
          // The run is over: it leaves the runner.
          await db.update(applications).set({ status: "FAILED", failureCode: "CANCELLED", failureReason: "test", containerId: null, runnerHost: null, vncWsPort: null }).where(eq(applications.id, job.id));
        }
        release();
        await settled;
        job.done = true;
      },
    };
  }

  let run: Holding | null = null;
  let look: Holding | null = null;
  let fast = plan.fastLaneAt;
  const slotFreed: number[] = [];
  for (let step = 0; step < 4000; step++) {
    const waitingRuns = runs.filter((j) => !j.done && j !== run?.job);
    const waitingLooks = plan.deadLooks ? [] : looks.filter((j) => !j.done && j !== look?.job);
    if (!run && !look && waitingRuns.length === 0 && waitingLooks.length === 0) break;
    const next = Math.min(
      run?.endsAt ?? Infinity, look?.endsAt ?? Infinity, fast ?? Infinity,
      ...(run ? [] : waitingRuns.map((j) => j.wakeAt)), ...waitingLooks.map((j) => j.wakeAt),
    );
    vi.setSystemTime(Math.max(Date.now(), next));
    const now = Date.now();
    if (now - T0 > 90 * MIN) break;
    if (fast !== undefined && fast <= now) {
      fast = undefined;
      await add("fast", { fastLane: true });
    }
    if (run && run.endsAt <= now) {
      await run.finish();
      run = null;
      slotFreed.push(now);
    }
    if (look && look.endsAt <= now) {
      await look.finish();
      look = null;
      slotFreed.push(now);
    }
    for (const j of waitingLooks.filter((x) => !x.done && x.wakeAt <= Date.now()).sort((a, b) => a.wakeAt - b.wakeAt)) {
      const h = await start(j, "look", plan.lookMs);
      if (h) look = h;
    }
    if (!run) {
      const due = runs.filter((j) => !j.done && j.wakeAt <= Date.now()).sort((a, b) => a.wakeAt - b.wakeAt)[0];
      if (due) run = await start(due, "run", RUN_MS);
    }
  }
  const rows = await db.select().from(formXrays).where(inArray(formXrays.applicationId, looks.map((l) => l.id)));
  return { events, rows, slotFreed, names: events.map((e) => e.name) };
}

/** Longest stretch of reads with no run between them. */
const inARow = (events: Event[]) => events.reduce((a, e) => (e.what === "look" ? { n: a.n + 1, max: Math.max(a.max, a.n + 1) } : { n: 0, max: a.max }), { n: 0, max: 0 }).max;

describe("one runner: fair turns between reads and runs", () => {
  it("reads three new forms after the running one, two at a time, without starving the queue", async () => {
    const lines: string[] = [];
    const r = await simulate({ runs: 5, looks: 3, lookMs: MIN, lines });
    expect(r.names.slice(0, 6)).toEqual(["run1", "new1", "new2", "run2", "new3", "run3"]);
    expect(r.names.filter((n) => n.startsWith("run"))).toEqual(["run1", "run2", "run3", "run4", "run5"]);
    for (const row of r.rows) expect(row).toMatchObject({ state: "DONE", coverage: "complete" });
    expect(Math.max(...r.events.filter((e) => e.what === "look").map((e) => e.at - T0))).toBeLessThan(15 * MIN);
    // Read forms join the queue and run.
    expect(r.names.filter((n) => n.startsWith("new"))).toHaveLength(6);
    const waits = lines.map((l) => JSON.parse(l) as { msg: string; reason?: string }).filter((l) => l.msg === "xray.wait");
    expect(waits.length).toBeGreaterThan(0);
    expect(new Set(waits.map((w) => w.reason))).toContain("run_ahead");
  }, 120_000);

  it("reads five new forms within the pending limit, even at two minutes a read", async () => {
    const r = await simulate({ runs: 5, looks: 5, lookMs: 2 * MIN - 1000 });
    const reads = r.events.filter((e) => e.what === "look");
    expect(reads).toHaveLength(5);
    for (const row of r.rows) expect(row).toMatchObject({ state: "DONE", coverage: "complete" });
    expect(Math.max(...reads.map((e) => e.at - T0)) + 2 * MIN).toBeLessThan(XRAY_PENDING_MAX_MS);
    expect(inARow(r.events)).toBeLessThanOrEqual(2);
  }, 120_000);

  it("lets a fast-lane application go before a due read", async () => {
    const r = await simulate({ runs: 3, looks: 3, lookMs: MIN, fastLaneAt: T0 + 3 * MIN });
    expect(r.names.slice(0, 3)).toEqual(["run1", "fast", "new1"]);
  }, 120_000);

  it("holds a free runner only briefly for a read whose job never comes", async () => {
    const r = await simulate({ runs: 4, looks: 2, lookMs: MIN, deadLooks: true });
    expect(r.names.slice(0, 4)).toEqual(["run1", "run2", "run3", "run4"]);
    const runs = r.events.filter((e) => e.what === "run").slice(0, 4);
    for (let i = 1; i < runs.length; i++) {
      const freed = runs[i - 1]!.at + RUN_MS;
      // The job notices the free runner within its 15 s recheck, then holds back 20 s at most.
      expect(runs[i]!.at - freed).toBeLessThanOrEqual(LOOK_HOLD_MS + 20_000);
    }
    expect(runs[3]!.at - T0).toBeLessThan(18 * MIN);
  }, 120_000);
});
