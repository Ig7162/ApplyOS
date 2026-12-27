import { spawn, type ChildProcess } from "node:child_process";
import { DelayedError, Queue, Worker } from "bullmq";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listPrepared } from "@/db/prepared";
import { applicationEvents, applications, submissions } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import { PAUSED_FOR_UPDATE_NOTE } from "@/domain/drain-plan";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { clearWorkerDrain, requestWorkerDrain } from "@/lib/worker-drain";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { FillerContext, FormFiller, StepResult } from "../automation/types";
import type { DockerClient } from "../docker/client";
import { createDrain, type DrainOptions } from "../drain";
import { createDrainWatch, DRAINED_EXIT_AFTER_MS } from "../drain-watch";
import { loadWorkerEnv } from "../env";
import { processApplicationRun, type RunDeps } from "./application-run";

const PORT = 7700 + Math.floor(Math.random() * 200);
const URL_ = `redis://127.0.0.1:${PORT}`;
let redisProc: ChildProcess;
let redis: Redis;
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;

beforeAll(async () => {
  redisProc = spawn("redis-server", ["--port", String(PORT), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  redis = new Redis(URL_, { maxRetriesPerRequest: null, retryStrategy: () => 100 });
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
  // Runs other tests left behind must not take up capacity.
  await db.delete(applications);
});

const keyring = { current: parseEeoKey("b".repeat(64)), previous: [] };
const docker: DockerClient = {
  createAndStart: async () => "cid-1",
  waitHealthy: async () => {},
  inspectRunner: async () => ({ status: "running", exitCode: null, oomKilled: false, logTail: "" }),
  runnerAddress: async () => "172.30.0.5",
  stopAndRemove: async () => {},
  forceRemove: async () => {},
  listManaged: async () => [],
};

/** Waits at review ("handoff"), fills forever ("busy"), or reaches review when told to ("later"). */
function form(mode: "handoff" | "busy" | "later", gate: Promise<void> = Promise.resolve()) {
  const state = { started: false };
  const filler: FormFiller = {
    matches: () => true,
    recheck: async () => [{ label: "City", kind: "text", required: true, filled: true, eeo: false, value: "Raleigh" }],
    async *run(c: FillerContext): AsyncGenerator<StepResult> {
      state.started = true;
      c.report?.(reportEntry({ label: "City", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Raleigh" }));
      if (mode === "busy") await new Promise<never>(() => {});
      if (mode === "later") await gate;
      yield { kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", isResolved: async () => false };
    },
  };
  return { filler, state };
}

function drainer(over: Partial<DrainOptions> = {}) {
  const report = vi.fn<DrainOptions["report"]>(async () => {});
  return { report, drain: createDrain({ graceMs: 200, maxMs: 8000, pause: async () => {}, report, ...over }) };
}

const env = loadWorkerEnv({
  DATABASE_URL: "postgres://x", REDIS_URL: URL_, RUNNER_SECRET_KEY: "k".repeat(32),
  HUMAN_WAIT_TIMEOUT_MS: "60000", RUN_TIMEOUT_MS: "60000", MAX_ACTIVE_RUNS: "1000", MAX_RUNNERS: "1000",
} as never);
function deps(filler: FormFiller, over: Partial<RunDeps> = {}): RunDeps {
  return {
    db, redis, createBlockingRedis: () => new Redis(URL_, { maxRetriesPerRequest: null }),
    docker, env, seccompProfileJson: "{}", filler, loadResume: async () => null,
    connectBrowser: async () => ({ page: async () => ({ url: () => "http://x", evaluate: async () => false, locator: () => ({ count: async () => 0 }) }) as never, close: async () => {} }),
    log: pino({ level: "silent" }), active: new Map(), eeoKeyring: () => keyring, recheckIntervalMs: 50, ...over,
  };
}
function job(id: string, extra: object = {}, attempt = 0) {
  const j = {
    data: { applicationId: id, attempt, ...extra } as Record<string, unknown>,
    moveToDelayed: vi.fn(async () => {}),
    updateData: vi.fn(async (data: Record<string, unknown>) => { j.data = data; }),
  };
  return j;
}
const run = (j: ReturnType<typeof job>, d: RunDeps) => {
  const done = d.drain!.track(processApplicationRun(j as never, "t", d));
  done.catch(() => {});
  return done;
};
const app = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;
const until = (fn: () => Promise<void> | void) => vi.waitFor(fn, { timeout: 15_000, interval: 50 });

describe("draining the worker", () => {
  it("parks a run that is waiting for the user, without a push of its own", async () => {
    const { app: a, user } = await seedApplication(db);
    const { drain, report } = drainer();
    const push = vi.fn<NonNullable<RunDeps["push"]>>(async () => ({ sent: 1, removed: 0, failed: 0 }));
    const done = run(job(a.id), deps(form("handoff").filler, { drain, push }));
    await until(async () => expect((await app(a.id)).status).toBe("AWAITING_HUMAN"));
    const summary = await drain.drain();
    await done;
    expect(summary).toMatchObject({ parked: 1, requeued: 0 });
    expect(await app(a.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED", containerId: null });
    expect((await listPrepared(db, user.id))[0]?.notes).toContain(PAUSED_FOR_UPDATE_NOTE);
    expect([...report.mock.calls[0]![1]]).toEqual([[user.id, 1]]);
    // Only the handoff's own message; nothing extra for the park.
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("parks at once a run that reaches its handoff during the grace", async () => {
    const { app: a } = await seedApplication(db);
    const { drain } = drainer({ graceMs: 30_000, maxMs: 40_000 });
    let release!: () => void;
    const f = form("later", new Promise<void>((r) => (release = r)));
    const done = run(job(a.id), deps(f.filler, { drain }));
    await until(() => expect(f.state.started).toBe(true));
    const draining = drain.drain();
    release();
    expect(await draining).toMatchObject({ parked: 1, requeued: 0 });
    await done;
    expect((await app(a.id)).failureCode).toBe("PREPARED");
    const events = await db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, a.id));
    expect(events.map((e) => e.toStatus)).not.toContain("AWAITING_HUMAN");
  });

  it("queues a running run again once, then parks it the next time", async () => {
    const { app: a } = await seedApplication(db);
    const first = drainer();
    const j = job(a.id);
    const f = form("busy");
    const done = run(j, deps(f.filler, { drain: first.drain }));
    await until(() => expect(f.state.started).toBe(true));
    const summary = await first.drain.drain();
    await expect(done).rejects.toBeInstanceOf(DelayedError);
    expect(summary).toMatchObject({ parked: 0, requeued: 1 });
    expect(await app(a.id)).toMatchObject({ status: "QUEUED", attemptCount: 1 });
    expect(j.data).toMatchObject({ attempt: 1, restartRequeued: true });
    const events = await db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, a.id));
    expect(events.filter((e) => (e.metadata as { event?: string } | null)?.event === "WORKER_RESTART_REQUEUED")).toHaveLength(1);

    const second = drainer();
    const again = form("busy");
    const done2 = run(job(a.id, { restartRequeued: true }, 1), deps(again.filler, { drain: second.drain }));
    await until(() => expect(again.state.started).toBe(true));
    expect(await second.drain.drain()).toMatchObject({ parked: 1, requeued: 0 });
    await done2;
    expect((await app(a.id)).failureCode).toBe("PREPARED");
  });

  it("queues a running run the user has already had again, so it carries on by itself", async () => {
    const { app: a } = await seedApplication(db);
    const { drain } = drainer();
    let resumed = false;
    const filler: FormFiller = {
      matches: () => true,
      recheck: async () => [],
      async *run(): AsyncGenerator<StepResult> {
        yield { kind: "NEEDS_HUMAN", reason: "LOGIN_REQUIRED", isResolved: async () => true };
        resumed = true;
        await new Promise<never>(() => {});
      },
    };
    const done = run(job(a.id), deps(filler, { drain }));
    await until(() => expect(resumed).toBe(true));
    expect(await drain.drain()).toMatchObject({ parked: 0, requeued: 1 });
    await done.catch(() => {});
    expect((await app(a.id)).status).toBe("QUEUED");
  });

  it("never parks or re-queues once Submit is on record: SUBMIT_UNKNOWN when time runs out", async () => {
    const { app: a, user } = await seedApplication(db);
    await db.insert(submissions).values({ userId: user.id, applicationId: a.id, attempt: 0, gateSnapshot: { reasons: [], labels: [] } });
    const { drain } = drainer({ graceMs: 100, maxMs: 2000 });
    const j = job(a.id);
    const f = form("busy");
    const done = run(j, deps(f.filler, { drain }));
    await until(() => expect(f.state.started).toBe(true));
    expect(await drain.drain()).toMatchObject({ parked: 0, requeued: 0, ended: 1 });
    await done;
    expect(await app(a.id)).toMatchObject({ status: "FAILED", failureCode: "SUBMIT_UNKNOWN", attemptCount: 0 });
    expect(j.moveToDelayed).not.toHaveBeenCalled();
  });

  it("starts nothing new while draining", async () => {
    const { app: a } = await seedApplication(db);
    const { drain } = drainer();
    await drain.drain();
    const j = job(a.id);
    await expect(run(j, deps(form("busy").filler, { drain }))).rejects.toBeInstanceOf(DelayedError);
    expect((await app(a.id)).status).toBe("QUEUED");
  });

  it("with a real queue: pauses it, and the re-queued job is there for the next worker", async () => {
    const { app: a } = await seedApplication(db);
    const queue = new Queue("drain-test", { connection: new Redis(URL_, { maxRetriesPerRequest: null }) });
    const workers: Worker[] = [];
    const start = (filler: FormFiller, drain: ReturnType<typeof createDrain>) => {
      const d = deps(filler, { drain });
      const w = new Worker("drain-test", (bull, token) => drain.track(processApplicationRun(bull, token, d)), {
        connection: new Redis(URL_, { maxRetriesPerRequest: null }), maxStalledCount: 0,
      });
      workers.push(w);
      return w;
    };
    const f = form("busy");
    // The drain and its worker need each other.
    const old = drainer({ pause: () => workers[0]!.pause(true) });
    const first = start(f.filler, old.drain);
    await queue.add("run", { applicationId: a.id, attempt: 0 }, { jobId: a.id, removeOnComplete: true, removeOnFail: true });
    await until(() => expect(f.state.started).toBe(true));
    expect(await old.drain.drain()).toMatchObject({ requeued: 1 });
    await first.close();

    const next = form("handoff");
    const after = drainer();
    start(next.filler, after.drain);
    await until(async () => expect((await app(a.id)).status).toBe("AWAITING_HUMAN"));
    await after.drain.drain();
    await Promise.all(workers.map((w) => w.close()));
    await queue.close();
  });

  it("drains on request, answers, and leaves if nothing restarts it", async () => {
    let clock = Date.now();
    const drain = vi.fn(async () => {});
    const exit = vi.fn();
    const tick = createDrainWatch({ redis, bootAt: clock - 1000, drain, exit, now: () => clock });
    const asked = requestWorkerDrain(redis, { timeoutMs: 5000, sleep: async () => tick() });
    expect(await asked).toBe(true);
    await tick();
    expect(drain).toHaveBeenCalledTimes(1);
    // A worker started after the request leaves it alone.
    const newer = vi.fn(async () => {});
    await createDrainWatch({ redis, bootAt: Date.now() + 1000, drain: newer, exit })();
    expect(newer).not.toHaveBeenCalled();
    await clearWorkerDrain(redis);
    await tick();
    expect(exit).not.toHaveBeenCalled();
    clock += DRAINED_EXIT_AFTER_MS;
    await tick();
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("gives up on a worker that does not answer", async () => {
    let clock = 0;
    expect(await requestWorkerDrain(redis, { timeoutMs: 1000, now: () => clock, sleep: async (ms) => void (clock += ms) })).toBe(false);
    await clearWorkerDrain(redis);
  });
});
