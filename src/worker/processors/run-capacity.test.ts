import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { DelayedError, Queue, Worker } from "bullmq";
import pino from "pino";
import { Redis } from "ioredis";
import { applications } from "@/db/schema";
import { transitionApplication } from "@/db/application-transitions";
import { createRunQueue, enqueueApplicationRun, sendRunSignal } from "@/queue/enqueue";
import { QUEUE_APPLICATION_RUN } from "@/queue/names";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { StepResult } from "../automation/types";
import type { DockerClient, ManagedContainer } from "../docker/client";
import { loadWorkerEnv } from "../env";
import { processApplicationRun, type RunDeps } from "./application-run";
import { runReconcile } from "./reconcile-run";
import { claimIfFree, hasFreeSlot } from "./run-capacity";

const PORT = 6900 + Math.floor(Math.random() * 400);
let redisProc: ChildProcess;
let redis: Redis;
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
const connect = () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null, retryStrategy: () => 100 });

beforeAll(async () => {
  redisProc = spawn("redis-server", ["--port", String(PORT), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  redis = connect();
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
  await db.delete(applications);
  await redis.flushall();
});

const env = (over: Record<string, string> = {}) =>
  loadWorkerEnv({ DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32), ...over } as never);

const container = (appId: string | null, id = "c1"): ManagedContainer => ({ id, name: `applyos-run-${appId}`, appId, attempt: 0, state: "running", deadline: null, workerHost: "local" });

function docker(containers: ManagedContainer[] = []): DockerClient {
  return {
    createAndStart: vi.fn(async () => "cid-1"),
    waitHealthy: vi.fn(async () => {}),
    inspectRunner: vi.fn(async () => ({ status: "running", exitCode: null, oomKilled: false, logTail: "" })),
    runnerAddress: vi.fn(async () => "172.30.0.5"),
    stopAndRemove: vi.fn(async () => {}),
    forceRemove: vi.fn(async () => {}),
    listManaged: vi.fn(async () => containers),
  };
}

const deps = (steps: StepResult[], over: Record<string, string> = {}, d = docker()): RunDeps => ({
  db, redis, createBlockingRedis: connect, docker: d, env: env(over), seccompProfileJson: "{}",
  filler: { matches: () => true, run: async function* () { for (const s of steps) yield s; } },
  loadResume: async () => null,
  connectBrowser: async () => ({ page: async () => ({}) as never, close: async () => {} }),
  log: pino({ level: "silent" }), active: new Map(),
});

const waitingStep: StepResult = { kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", isResolved: async () => false };
const status = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0].status;
const start = (id: string) => transitionApplication(db, { id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
const pause = async (id: string) => {
  await start(id);
  await transitionApplication(db, { id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "FINAL_REVIEW" });
};
const app = async () => (await seedApplication(db)).app.id;

describe("run limits", () => {
  it("defaults to 2 active runs and 6 runners, also when compose passes blanks", () => {
    expect(env()).toMatchObject({ MAX_ACTIVE_RUNS: 2, MAX_RUNNERS: 6 });
    expect(env({ MAX_ACTIVE_RUNS: "", MAX_RUNNERS: "" })).toMatchObject({ MAX_ACTIVE_RUNS: 2, MAX_RUNNERS: 6 });
    expect(() => env({ MAX_ACTIVE_RUNS: "0" })).toThrow();
  });

  it("counts RUNNING against MAX_ACTIVE_RUNS and every live runner against MAX_RUNNERS", async () => {
    const free = (over: Record<string, string>, containers: ManagedContainer[] = []) =>
      hasFreeSlot({ db, docker: docker(containers), env: env(over) });
    const [a, b] = [await app(), await app()];
    await pause(a);
    await pause(b);
    // Waiting runs hold no active slot, but they do hold a runner.
    expect(await free({ MAX_ACTIVE_RUNS: "1", MAX_RUNNERS: "3" })).toBe(true);
    expect(await free({ MAX_ACTIVE_RUNS: "1", MAX_RUNNERS: "2" })).toBe(false);
    // Their own containers are not counted twice; an orphan or one being torn down is counted.
    expect(await free({ MAX_RUNNERS: "3" }, [container(a)])).toBe(true);
    expect(await free({ MAX_RUNNERS: "3" }, [container("gone")])).toBe(false);
    const c = await app();
    await start(c);
    expect(await free({ MAX_ACTIVE_RUNS: "1", MAX_RUNNERS: "9" })).toBe(false);
    expect(await free({ MAX_ACTIVE_RUNS: "2", MAX_RUNNERS: "9" })).toBe(true);
  });

  it("jobs claiming at the same moment cannot both take the last slot", async () => {
    const [a, b] = [await app(), await app()];
    const d = { db, docker: docker(), env: env({ MAX_ACTIVE_RUNS: "1" }) };
    const results = await Promise.all([a, b].map((id) => claimIfFree(d, () => start(id))));
    expect(results.sort()).toEqual([false, true]);
    expect([await status(a), await status(b)].sort()).toEqual(["QUEUED", "RUNNING"]);
  });

  it("a slot taken during the preflight delays the job without claiming", async () => {
    const mine = (await seedApplication(db, { jobUrl: "https://jobs.example.com/1" })).app.id;
    const other = await app();
    const moveToDelayed = vi.fn(async () => {});
    const d = docker();
    const run = processApplicationRun(
      { data: { applicationId: mine, attempt: 0 }, moveToDelayed } as never, "tok",
      {
        ...deps([], { MAX_ACTIVE_RUNS: "1", RUNNER_EGRESS_PROXY: "http://proxy:3128" }, d),
        preflight: async () => { await start(other); return { ok: true as const }; },
      },
    );
    await expect(run).rejects.toBeInstanceOf(DelayedError);
    expect(await status(mine)).toBe("QUEUED");
    expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), "tok");
    expect(d.createAndStart).not.toHaveBeenCalled();
    expect(await redis.exists(`applyos:run:${mine}:heartbeat`)).toBe(0);
  });

  it("a blocked job stays QUEUED and delayed, uses no attempt, and the reaper does not enqueue it again", async () => {
    const [busy, queued] = [await app(), await app()];
    await start(busy);
    await redis.set(`applyos:run:${busy}:heartbeat`, "1");
    const queue = createRunQueue(connect());
    await enqueueApplicationRun(queue, db, queued, 0);
    const d = deps([], { MAX_ACTIVE_RUNS: "1" }, docker([container(busy)]));
    const worker = new Worker(QUEUE_APPLICATION_RUN, (job, token) => processApplicationRun(job, token, d), { connection: connect() });
    try {
      await vi.waitFor(async () => expect(await (await queue.getJob(queued))?.getState()).toBe("delayed"), { timeout: 5000 });
      expect((await queue.getJob(queued))?.attemptsMade).toBe(0);
      expect(await status(queued)).toBe("QUEUED");

      const later = new Date(Date.now() + 10 * 60_000);
      const actions = await runReconcile(
        { db, redis, runQueue: queue, docker: d.docker, env: d.env, log: d.log }, later,
      );
      expect(actions.filter((x) => x.kind === "REENQUEUE")).toEqual([]);
      expect(await queue.getJobCountByTypes("waiting", "delayed", "active")).toBe(1);
    } finally {
      await worker.close();
      await (queue as Queue).close();
    }
  });

  it("a waiting run lets a queued one start, and resuming is never blocked", async () => {
    const [first, second] = [await app(), await app()];
    const limits = { MAX_ACTIVE_RUNS: "1", MAX_RUNNERS: "2" };
    const resume = (id: string) => sendRunSignal(redis, id, { kind: "RESUME", attempt: 0, actor: "USER", at: new Date().toISOString() });
    const run = processApplicationRun({ data: { applicationId: first, attempt: 0 } } as never, "t", deps([{ ...waitingStep, reason: "CAPTCHA" } as StepResult, { kind: "SUBMITTED" }], limits));
    await vi.waitFor(async () => expect(await status(first)).toBe("AWAITING_HUMAN"), { timeout: 8000 });
    await start(second); // the only active slot
    await resume(first);
    await run;
    expect(await status(first)).toBe("SUBMITTED");
  });
});
