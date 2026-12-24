/** "Free the slot" and "Ready before you wake" through the run processor (PGlite, real Redis). */
import { spawn, type ChildProcess } from "node:child_process";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getBatch } from "@/db/batch-review";
import { getFreeSlotAfterMinutes, setFreeSlotAfterMinutes } from "@/db/free-slot";
import { saveOvernightSettings } from "@/db/overnight";
import { listPrepared, resumePrepared } from "@/db/prepared";
import { applicationEvents, applications, submissions, users } from "@/db/schema";
import type { HumanReason } from "@/domain/application-transition";
import { controlInputKey } from "@/lib/redis";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { FormFiller, StepResult } from "../automation/types";
import type { DockerClient } from "../docker/client";
import { loadWorkerEnv } from "../env";
import { processApplicationRun, type RunDeps } from "./application-run";

const PORT = 7750 + Math.floor(Math.random() * 200);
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
  await db.delete(users);
});

const docker: DockerClient = {
  createAndStart: async () => "cid-1",
  waitHealthy: async () => {},
  inspectRunner: async () => ({ status: "running", exitCode: null, oomKilled: false, logTail: "" }),
  runnerAddress: async () => "172.30.0.5",
  stopAndRemove: async () => {},
  forceRemove: async () => {},
  listManaged: async () => [],
};
const handoff = (reason: HumanReason): FormFiller => ({
  matches: () => true,
  async *run(): AsyncGenerator<StepResult> {
    yield { kind: "NEEDS_HUMAN", reason, isResolved: async () => false };
  },
});

function deps(over: Partial<RunDeps> = {}, reason: HumanReason = "FINAL_REVIEW", timeoutMs = 3000): RunDeps {
  return {
    db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }),
    docker,
    env: loadWorkerEnv({
      DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32),
      HUMAN_WAIT_TIMEOUT_MS: String(timeoutMs), RUN_TIMEOUT_MS: "60000", MAX_ACTIVE_RUNS: "1", MAX_RUNNERS: "1",
    } as never),
    seccompProfileJson: "{}", filler: handoff(reason), loadResume: async () => null,
    connectBrowser: async () => ({ page: async () => ({ url: () => "http://x", evaluate: async () => false, locator: () => ({ count: async () => 0 }) }) as never, close: async () => {} }),
    log: pino({ level: "silent" }), active: new Map(), freeSlotMinuteMs: 50, ...over,
  };
}
const run = (id: string, d: RunDeps, attempt = 0) =>
  processApplicationRun({ data: { applicationId: id, attempt }, moveToDelayed: vi.fn(async () => {}) } as never, "t", d);
const row = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;
const waited = async (id: string) =>
  (await db.select().from(applicationEvents).where(and(eq(applicationEvents.applicationId, id), eq(applicationEvents.toStatus, "AWAITING_HUMAN")))).length > 0;
/** How the wait ended: parked early to free the slot (well before the 20 s limit) or still there. */
async function timed(p: Promise<void>) {
  const from = Date.now();
  await p;
  return Date.now() - from;
}

describe("free the slot", () => {
  it("parks an idle wait when another user's application is queued", async () => {
    const a = await seedApplication(db);
    await seedApplication(db);
    const ms = await timed(run(a.app.id, deps({}, "LOGIN_REQUIRED", 20_000)));
    expect(ms).toBeLessThan(10_000);
    expect(await waited(a.app.id)).toBe(true);
    expect(await row(a.app.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED", containerId: null });
    expect(await listPrepared(db, a.user.id)).toMatchObject([{ reason: "LOGIN_REQUIRED", humanTouched: true }]);
  });

  it.each([
    ["nothing else is queued", async () => {}],
    ["the other one is held for tonight", async () => {
      const b = await seedApplication(db);
      await db.update(applications).set({ overnightHold: true }).where(eq(applications.id, b.app.id));
    }],
    ["it is switched off", async (userId: string) => {
      await seedApplication(db);
      await setFreeSlotAfterMinutes(db, userId, 0);
    }],
    ["the user is typing in a control session", async (_u: string, id: string) => {
      await seedApplication(db);
      await redis.set(controlInputKey(id), String(Date.now() + 60_000), "EX", 60);
    }],
  ])("keeps waiting when %s", async (_name, arrange) => {
    const a = await seedApplication(db);
    await arrange(a.user.id, a.app.id);
    // Ends only at the hard limit, so it lasts the whole of it.
    expect(await timed(run(a.app.id, deps({}, "FINAL_REVIEW", 4000)))).toBeGreaterThanOrEqual(4000);
  });

  it("never parks with a Submit press on record", async () => {
    const a = await seedApplication(db);
    await seedApplication(db);
    await db.insert(submissions).values({ userId: a.user.id, applicationId: a.app.id, attempt: 0, gateSnapshot: { reasons: [], labels: [] } });
    expect(await timed(run(a.app.id, deps({}, "FINAL_REVIEW", 4000)))).toBeGreaterThanOrEqual(4000);
    expect((await row(a.app.id)).failureCode).toBe("SUBMIT_UNKNOWN");
  });

  it("defaults to 2 minutes and reads 0 as off", async () => {
    const a = await seedApplication(db);
    expect(await getFreeSlotAfterMinutes(db, a.user.id)).toBe(2);
    await setFreeSlotAfterMinutes(db, a.user.id, "0");
    expect(await getFreeSlotAfterMinutes(db, a.user.id)).toBeNull();
  });
});

const NIGHT = new Date("2026-12-23T23:30:00-05:00");
const DAY = new Date("2026-12-23T12:00:00-05:00");
async function nightOwl() {
  const seeded = await seedApplication(db);
  await saveOvernightSettings(db, seeded.user.id, {
    enabled: true, start: "23:00", end: "07:00", timeZone: "America/New_York", maxPerNight: 10, source: "queued", fitThreshold: 80, parallel: 2,
  });
  return seeded;
}

describe("ready before you wake", () => {
  it.each(["UNKNOWN_FIELD", "FINAL_REVIEW", "LOGIN_REQUIRED", "WORKDAY_ACCOUNT", "CAPTCHA"] as const)(
    "inside the window parks a %s handoff without waiting",
    async (reason) => {
      const a = await nightOwl();
      const push = vi.fn<NonNullable<RunDeps["push"]>>(async () => ({ sent: 1, removed: 0, failed: 0 }));
      await run(a.app.id, deps({ now: () => NIGHT, push }, reason, 20_000));
      expect(await waited(a.app.id)).toBe(false);
      expect(await row(a.app.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED" });
      expect(await listPrepared(db, a.user.id)).toMatchObject([{ reason, humanTouched: false }]);
      expect(push.mock.calls.map(([, m]) => m.title)).toEqual(["ApplyOS"]);
    },
  );

  it("outside the window waits as before", async () => {
    const a = await nightOwl();
    await run(a.app.id, deps({ now: () => DAY }, "FINAL_REVIEW", 100));
    expect(await waited(a.app.id)).toBe(true);
  });

  it("waits for a user who opened the prepared one themselves", async () => {
    const a = await nightOwl();
    await run(a.app.id, deps({ now: () => NIGHT }));
    await resumePrepared(db, a.user.id, a.app.id);
    await run(a.app.id, deps({ now: () => NIGHT }, "FINAL_REVIEW", 100), 1);
    expect(await waited(a.app.id)).toBe(true);
  });

  it("opens batch review on the morning stack after a parked night", async () => {
    const a = await nightOwl();
    await run(a.app.id, deps({ now: () => NIGHT }));
    // The row is stamped with the real clock: put it inside last night.
    await db.update(applications).set({ failedAt: NIGHT }).where(eq(applications.id, a.app.id));
    const morning = new Date("2026-12-24T08:00:00-05:00");
    expect(await getBatch(db, a.user.id, null, morning)).toMatchObject({ sort: "morning", total: 1, cards: [{ postingClosed: false }] });
    expect((await getBatch(db, a.user.id, null, morning, "oldest")).sort).toBe("oldest");
    expect((await getBatch(db, a.user.id, null, new Date("2026-12-26T08:00:00-05:00"))).sort).toBe("oldest");
  });
});
