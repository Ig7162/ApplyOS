import { spawn, type ChildProcess } from "node:child_process";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listApplications } from "@/db/applications";
import { saveFeedSettings } from "@/db/feed";
import { saveFirstHourSettings } from "@/db/first-hour";
import { listJobMatches, saveJobCriteria } from "@/db/jobs";
import { saveOvernightSettings } from "@/db/overnight";
import { getRunsUsedToday, setDailyRunCap } from "@/db/run-quota";
import { applications } from "@/db/schema";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { ensureWatchlistSeeded } from "@/db/watchlist";
import { firstHourKey } from "@/lib/first-hour-cap";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { runJobFeed, type JobFeedDeps } from "./job-feed";
import { runSimplifyFeed } from "./simplify-feed";

const PORT = 6400 + Math.floor(Math.random() * 400);
let redisProc: ChildProcess;
let redis: Redis;
let ctx: Awaited<ReturnType<typeof createTestDb>> | null = null;
let db: TestDb;
let userId: string;
let clock: Date;
const log = pino({ level: "silent" });

beforeAll(async () => {
  redisProc = spawn("redis-server", ["--port", String(PORT), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  redis = new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null, retryStrategy: () => 100 });
  await redis.ping();
});
afterAll(async () => {
  redis.disconnect();
  redisProc.kill("SIGTERM");
  await ctx?.close();
});
beforeEach(async () => {
  await redis.flushall();
  await ctx?.close();
  ctx = await createTestDb();
  db = ctx.db;
  clock = new Date("2026-12-23T17:00:00Z"); // noon in New York
  userId = (await seedApplication(db)).user.id;
  await saveJobCriteria(db, userId, DEFAULT_JOB_CRITERIA);
  await ensureWatchlistSeeded(db, userId, clock, [{ ats: "GREENHOUSE", token: "acme", name: "Acme" }]);
});

const enable = (over: Partial<{ minFit: number; maxPerDay: number }> = {}) =>
  saveFirstHourSettings(db, userId, { enabled: true, minFit: 60, maxPerDay: 5, ...over });

const job = (id: number, minutesAgo = 5) => ({
  id, title: "Software Engineer, New Grad", absolute_url: `https://boards.greenhouse.io/acme/jobs/${id}`,
  first_published: new Date(clock.getTime() - minutesAgo * 60_000).toISOString(), location: { name: "Raleigh, NC" }, content: "New grads welcome",
});

function deps(jobs: () => unknown[], extra: Partial<JobFeedDeps> = {}) {
  const runs: string[] = [];
  const push = vi.fn<NonNullable<JobFeedDeps["push"]>>(async () => ({ sent: 1, removed: 0, failed: 0 }));
  const d: JobFeedDeps = {
    db, log, now: () => clock, sleep: async () => undefined, random: () => 0, intervalMs: 600_000, jitterMs: 0,
    requestBudget: 100, alertScore: 70, autoQueueScore: 80, seed: [],
    fetcher: { now: () => clock, fetch: async () => new Response(JSON.stringify({ jobs: jobs() })) },
    enqueueRun: async (id) => void runs.push(id), mailer: null, mailFrom: "a@applyos.local", push, counter: redis,
    ...extra,
  };
  const firstHourPushes = () => push.mock.calls.map((c) => c[1]).filter((m) => m.body.endsWith("applying now"));
  return { d, runs, firstHourPushes };
}

/** Only what the feeds queued: the application seeded for the user is left out. */
const queued = async () =>
  (await db.select().from(applications).where(eq(applications.userId, userId))).filter((a) => /(greenhouse|lever)\.(io|co)\/acme\//.test(a.jobUrl));

describe("first-hour mode in the feed", () => {
  it("does nothing while off", async () => {
    const { d, runs } = deps(() => [job(1)]);
    expect((await runJobFeed(d)).firstHour).toBe(0);
    expect(runs).toEqual([]);
    expect(await queued()).toEqual([]);
  });

  it("queues a fresh strong match once, in the fast lane, and tags it", async () => {
    await enable();
    const { d, runs, firstHourPushes } = deps(() => [job(1), job(2, 90)]);
    expect((await runJobFeed(d)).firstHour).toBe(1);
    expect((await runJobFeed(d)).firstHour).toBe(0);
    const [app] = await queued();
    expect(app).toMatchObject({ fastLane: true, overnightHold: false, status: "QUEUED" });
    expect(runs).toEqual([app!.id]);
    expect(await getRunsUsedToday(db, userId, clock)).toBe(1);
    expect(firstHourPushes()).toEqual([{ title: "ApplyOS", body: "New: Acme — Software Engineer, New Grad, applying now", url: `/applications/${app!.id}/live`, urgent: true }]);
    const tagged = (await listJobMatches(db, userId, ["QUEUED"])).map((m) => m.firstHourQueuedAt);
    expect(tagged).toEqual([clock]);
    expect((await listApplications(db, userId)).filter((a) => a.firstHour).map((a) => a.id)).toEqual([app!.id]);
  });

  it("wins over auto-queue for the same job", async () => {
    await enable();
    await saveFeedSettings(db, userId, { emailAlerts: false, autoQueue: true });
    const { d, runs } = deps(() => [job(1)], { autoQueueScore: 0 });
    expect(await runJobFeed(d)).toMatchObject({ firstHour: 1, autoQueued: 0 });
    expect(runs).toHaveLength(1);
    expect((await queued())[0]?.fastLane).toBe(true);
  });

  it("stops at the daily limit", async () => {
    await enable({ maxPerDay: 2 });
    let jobs = [job(1), job(2), job(3)];
    const { d, runs } = deps(() => jobs);
    expect((await runJobFeed(d)).firstHour).toBe(2);
    jobs = [...jobs, job(4)];
    expect((await runJobFeed(d)).firstHour).toBe(0);
    expect(runs).toHaveLength(2);
    expect(await redis.get(firstHourKey(userId, clock))).toBe("2");
  });

  it("takes no first-hour place when the daily run cap is spent", async () => {
    await enable();
    await setDailyRunCap(db, userId, 1);
    const { d, runs } = deps(() => [job(1), job(2)]);
    expect((await runJobFeed(d)).firstHour).toBe(1);
    expect(runs).toHaveLength(1);
    expect(await redis.get(firstHourKey(userId, clock))).toBe("1");
  });

  it("queues nothing when Redis is down or absent", async () => {
    await enable();
    const down = async (): Promise<never> => { throw new Error("redis down"); };
    const broken = deps(() => [job(1)], { counter: { incr: down, decr: down, expire: down } });
    expect((await runJobFeed(broken.d)).firstHour).toBe(0);
    expect((await runJobFeed(deps(() => [job(1)], { counter: undefined }).d)).firstHour).toBe(0);
    expect(await queued()).toEqual([]);
    expect(broken.firstHourPushes()).toEqual([]);
  });

  it("holds for the overnight mode inside its window", async () => {
    await enable();
    await saveOvernightSettings(db, userId, {
      enabled: true, start: "23:00", end: "07:00", timeZone: "America/New_York", maxPerNight: 10, source: "queued", fitThreshold: 80, parallel: 2,
    });
    clock = new Date("2026-12-23T07:00:00Z"); // 02:00 in New York
    const { d, runs, firstHourPushes } = deps(() => [job(1)]);
    expect((await runJobFeed(d)).firstHour).toBe(1);
    expect((await queued())[0]).toMatchObject({ fastLane: false, overnightHold: true, overnightNight: null });
    expect(runs).toEqual([]);
    expect(firstHourPushes()[0]).not.toHaveProperty("urgent");
  });

  it("works from the SimplifyJobs poll and keeps to citizenship flags", async () => {
    await enable();
    const row = (id: number, flag: string) =>
      `<tr><td>Acme ${flag}</td><td>Software Engineer, New Grad</td><td>Raleigh, NC</td><td><a href="https://jobs.lever.co/acme/${id}">Apply</a></td><td>0d</td></tr>`;
    const body = `<table><tr><th>Company</th><th>Role</th><th>Location</th><th>Application</th><th>Age</th></tr>${row(1, "")}${row(2, "🇺🇸")}</table>`;
    const { d, runs } = deps(() => []);
    const report = await runSimplifyFeed({ ...d, intervalMs: 300_000, fetch: async () => new Response(body) });
    expect(report.firstHour).toBe(1);
    expect(runs).toHaveLength(1);
    const [app] = await db.select().from(applications).where(eq(applications.id, runs[0]!));
    expect(app?.jobUrlNormalized).toContain("acme/1");
  });
});
