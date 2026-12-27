import { spawn, type ChildProcess } from "node:child_process";
import { DelayedError } from "bullmq";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { countInFlight } from "@/db/overnight";
import { queueJobMatches } from "@/db/jobs";
import { deleteOldSiteOutcomes, heldForReadiness, listSiteOutcomes, markRunAnyway, recordSiteOutcome } from "@/db/site-readiness";
import { finishXray, requestXray } from "@/db/xray";
import { applications, jobMatches, jobPostings, jobSources, siteOutcomes } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import { FILLER_GENERATION, HOLD_RECHECK_MS } from "@/domain/site-readiness";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { DockerClient } from "../docker/client";
import { loadWorkerEnv } from "../env";
import type { FormFiller, StepResult } from "../automation/types";
import { processApplicationRun, type RunDeps } from "./application-run";

const PORT = 6400 + Math.floor(Math.random() * 400);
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

const DAY = 24 * 60 * 60_000;
let seq = 0;
const link = (host: string) => `https://${host}/jobs/${++seq}`;

/** A user with one new queued job on `host`, and optionally that many failures there from other jobs. */
async function setup(host = "careers.broken.com", failures = 2, ageDays = 1) {
  const url = link(host);
  const seeded = await seedApplication(db, { jobUrl: url, jobUrlNormalized: url });
  for (let i = 0; i < failures; i++) await failed(seeded, host, ageDays);
  return { ...seeded, url };
}
type Seeded = Awaited<ReturnType<typeof seedApplication>>;
async function another(s: Seeded, url: string, over: Partial<typeof applications.$inferInsert> = {}) {
  const [app] = await db
    .insert(applications)
    .values({ userId: s.user.id, candidateProfileId: s.profile.id, jobUrl: url, jobUrlNormalized: url, company: "Acme", role: "Engineer", ...over })
    .returning();
  return app!;
}
/** A past failure on `host`, from a finished (failed) application. */
async function failed(s: Seeded, host: string, ageDays = 1) {
  const url = link(host);
  const past = await another(s, url, { status: "FAILED", failureCode: "AUTOMATION_ERROR", failureReason: "x", failedAt: new Date(), attemptCount: 1 });
  await recordSiteOutcome(db, { userId: s.user.id, applicationId: past.id, attempt: 1, url, outcome: "COULD_NOT", code: "NO_FORM" }, new Date(Date.now() - ageDays * DAY));
}
const held = async (s: { user: { id: string } }, id: string, opts: { now?: Date; generation?: number } = {}) =>
  (await heldForReadiness(db, s.user.id, { ids: [id], ...opts })).has(id);

function makeDeps(filler: FormFiller, over: Partial<RunDeps> = {}) {
  const createAndStart = vi.fn(async () => "cid-1");
  const docker = {
    createAndStart, waitHealthy: vi.fn(async () => {}),
    inspectRunner: vi.fn(async () => ({ status: "running", exitCode: null, oomKilled: false, logTail: "" })),
    runnerAddress: vi.fn(async () => "172.30.0.5"), stopAndRemove: vi.fn(async () => {}), forceRemove: vi.fn(async () => {}), listManaged: vi.fn(async () => []),
  } as unknown as DockerClient;
  const deps: RunDeps = {
    db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }), docker,
    env: loadWorkerEnv({ DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32), MAX_ACTIVE_RUNS: "1000", MAX_RUNNERS: "1000" } as never),
    seccompProfileJson: "{}", filler, loadResume: async () => null,
    connectBrowser: async () => ({ page: async () => ({}) as never, close: async () => {} }),
    log: pino({ level: "silent" }), active: new Map(), readiness: true, preflight: async () => ({ ok: true }), ...over,
  };
  return { deps, createAndStart };
}
const submits: FormFiller = { matches: () => true, run: async function* (): AsyncGenerator<StepResult> { yield { kind: "SUBMITTED" }; } };
const job = (id: string) => ({ data: { applicationId: id, attempt: 0 }, updateData: vi.fn(async () => {}), moveToDelayed: vi.fn(async () => {}) });
const run = (j: ReturnType<typeof job>, deps: RunDeps) => processApplicationRun(j as never, "t", deps);
const row = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;

describe("the gate", () => {
  it("keeps a not-ready job queued, claims no slot, and looks again later", async () => {
    const { app } = await setup();
    const { deps, createAndStart } = makeDeps(submits);
    const j = job(app.id);
    const before = Date.now();
    await expect(run(j, deps)).rejects.toBeInstanceOf(DelayedError);
    expect(createAndStart).not.toHaveBeenCalled();
    expect(await row(app.id)).toMatchObject({ status: "QUEUED", attemptCount: 0, startedAt: null });
    expect((j.moveToDelayed.mock.calls[0] as unknown as [number])[0]).toBeGreaterThanOrEqual(before + HOLD_RECHECK_MS);
  });

  it.each([["fast lane", { fastLane: true }], ["run anyway", { runAnyway: true }]])("lets %s through", async (_name, set) => {
    const { app } = await setup();
    await db.update(applications).set(set).where(eq(applications.id, app.id));
    const { deps, createAndStart } = makeDeps(submits);
    await run(job(app.id), deps);
    expect(createAndStart).toHaveBeenCalled();
    expect((await row(app.id)).status).toBe("SUBMITTED");
  }, 30_000);

  it("runs as today when the check fails", async () => {
    const { app } = await setup();
    const broken = new Proxy(db, {
      get(target, key) {
        if (key !== "select") return Reflect.get(target, key) as unknown;
        return (fields: Record<string, unknown>) => {
          if (fields && "runAnyway" in fields) throw new Error("boom");
          return target.select(fields as never);
        };
      },
    });
    const { deps } = makeDeps(submits, { db: broken });
    await run(job(app.id), deps);
    expect((await row(app.id)).status).toBe("SUBMITTED");
  }, 30_000);

  it("wakes when the filler generation rises or the evidence ages out, one job at a time", async () => {
    const s = await setup("careers.retry.com");
    const second = await another(s, link("careers.retry.com"), { createdAt: new Date(Date.now() + 1000) });
    expect([await held(s, s.app.id), await held(s, second.id)]).toEqual([true, true]);
    for (const opts of [{ generation: FILLER_GENERATION + 1 }, { now: new Date(Date.now() + 15 * DAY) }]) {
      expect([await held(s, s.app.id, opts), await held(s, second.id, opts)]).toEqual([false, true]);
    }
    // While the retry runs, nothing else on that site starts.
    await db.update(applications).set({ status: "RUNNING", startedAt: new Date() }).where(eq(applications.id, s.app.id));
    expect(await held(s, second.id, { generation: FILLER_GENERATION + 1 })).toBe(true);
  });

  it("uses this job's form read", async () => {
    const s = await setup("careers.frame.com", 0);
    await requestXray(db, s.user.id, s.app.id);
    await finishXray(db, s.user.id, s.app.id, { state: "DONE", code: "NO_FORM", coverage: "not_readable", aiOn: false, questions: [] });
    expect((await heldForReadiness(db, s.user.id)).get(s.app.id)).toBe("ApplyOS couldn't read this form.");
    expect(await held(s, s.app.id, { generation: FILLER_GENERATION + 1 })).toBe(false);
  });

  it("never holds a retried job", async () => {
    const s = await setup();
    await db.update(applications).set({ attemptCount: 1 }).where(eq(applications.id, s.app.id));
    expect(await held(s, s.app.id)).toBe(false);
  });
});

describe("recording", () => {
  const rows = (id: string) => db.select().from(siteOutcomes).where(eq(siteOutcomes.applicationId, id));

  it("writes codes only when an attempt ends", async () => {
    const s = await setup("careers.ok.com", 0);
    const filler: FormFiller = {
      matches: () => true,
      run: async function* (c): AsyncGenerator<StepResult> {
        c.report?.(reportEntry({ label: "Favourite secret", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "hunter2" }));
        yield { kind: "SUBMITTED" };
      },
    };
    await run(job(s.app.id), makeDeps(filler).deps);
    await vi.waitFor(async () => expect(await rows(s.app.id)).toHaveLength(1));
    const [stored] = await rows(s.app.id);
    expect(stored).toEqual({
      applicationId: s.app.id, attempt: 0, userId: s.user.id, family: "careers.ok.com", board: "careers.ok.com",
      outcome: "FINISHED", code: "SUBMITTED", generation: FILLER_GENERATION, at: expect.any(Date),
    });
  }, 30_000);

  it("records a filler that breaks as could-not", async () => {
    const s = await setup("careers.crash.com", 0);
    const filler: FormFiller = { matches: () => true, run: async function* (): AsyncGenerator<StepResult> { throw new Error("selector exploded"); } };
    await run(job(s.app.id), makeDeps(filler).deps).catch(() => {});
    await vi.waitFor(async () => expect(await rows(s.app.id)).toMatchObject([{ outcome: "COULD_NOT", code: "AUTOMATION_ERROR" }]));
  }, 30_000);

  it("is owner scoped and swept after 90 days", async () => {
    const mine = await setup("careers.mine.com");
    const theirs = await setup("careers.mine.com", 0);
    expect(await held(mine, mine.app.id)).toBe(true);
    expect(await held(theirs, theirs.app.id)).toBe(false);
    expect((await heldForReadiness(db, theirs.user.id, { ids: [mine.app.id] })).size).toBe(0);
    expect(await markRunAnyway(db, theirs.user.id, mine.app.id)).toBe(false);
    expect(await markRunAnyway(db, mine.user.id, mine.app.id)).toBe(true);
    expect(await held(mine, mine.app.id)).toBe(false);
    await deleteOldSiteOutcomes(db, new Date(Date.now() + 92 * DAY));
    expect(await listSiteOutcomes(db, mine.user.id)).toEqual([]);
  });
});

describe("automatic paths", () => {
  it("auto-queueing skips a not-ready site; the user's own tick does not", async () => {
    const s = await setup("jobs.skip.com");
    const [source] = await db.insert(jobSources).values({ ats: "GREENHOUSE", slug: `skip${++seq}`, label: "Skip" }).returning();
    const url = link("jobs.skip.com");
    const [posting] = await db
      .insert(jobPostings)
      .values({ sourceId: source!.id, externalId: "1", title: "Engineer", url, urlNormalized: url, location: "NC", firstSeenAt: new Date(), lastSeenAt: new Date() } as never)
      .returning();
    const [match] = await db.insert(jobMatches).values({ userId: s.user.id, postingId: posting!.id, score: 90 } as never).returning();
    expect(await queueJobMatches(db, s.user.id, [match!.id], new Date(), { skipNotReady: true })).toMatchObject({ queued: [], skipped: 1 });
    expect((await queueJobMatches(db, s.user.id, [match!.id])).queued).toHaveLength(1);
  });

  it("a held job takes no overnight parallel place", async () => {
    const s = await setup();
    await db.update(applications).set({ overnightHold: true, overnightNight: "2026-12-26" }).where(eq(applications.id, s.app.id));
    expect(await countInFlight(db, s.user.id, "2026-12-26")).toBe(1);
    const notReady = await heldForReadiness(db, s.user.id);
    expect(await countInFlight(db, s.user.id, "2026-12-26", [...notReady.keys()])).toBe(0);
  });
});
