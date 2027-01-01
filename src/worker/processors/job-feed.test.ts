import { vi, afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import pino from "pino";
import { listNotifications, saveFeedSettings } from "@/db/feed";
import { saveJobCriteria } from "@/db/jobs";
import { getRunsUsedToday, setDailyRunCap } from "@/db/run-quota";
import { jobMatches, jobPostings, jobSources, notifications } from "@/db/schema";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { addWatchCompany, listWatchCompanies, removeWatchCompany, suggestCompanies, ensureWatchlistSeeded } from "@/db/watchlist";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { OutgoingMail } from "@/worker/mail/mailer";
import { backoffMs, runFeedDiscovery, runJobFeed, type JobFeedDeps } from "./job-feed";

let ctx: Awaited<ReturnType<typeof createTestDb>> | null = null;
let db: TestDb;
let userId: string;
let clock: Date;
const log = pino({ level: "silent" });
const minutes = (n: number) => new Date(clock.getTime() + n * 60_000);

beforeEach(async () => {
  await ctx?.close();
  ctx = await createTestDb();
  db = ctx.db;
  clock = new Date("2026-12-22T12:00:00Z");
  userId = (await seedApplication(db)).user.id;
  await saveJobCriteria(db, userId, DEFAULT_JOB_CRITERIA);
  await ensureWatchlistSeeded(db, userId, clock, [{ ats: "GREENHOUSE", token: "acme", name: "Acme" }]);
});
afterAll(async () => ctx?.close());

const job = (id: number, over: Record<string, unknown> = {}) => ({
  id, title: "Software Engineer, New Grad", absolute_url: `https://boards.greenhouse.io/acme/jobs/${id}`,
  first_published: new Date(clock.getTime() - 5 * 60_000).toISOString(), location: { name: "Raleigh, NC" }, content: "New grads welcome", ...over,
});

function deps(jobs: () => unknown[], extra: Partial<JobFeedDeps> = {}) {
  const sent: OutgoingMail[] = [];
  const runs: string[] = [];
  const d: JobFeedDeps = {
    db, log, now: () => clock, sleep: async () => undefined, random: () => 0, intervalMs: 600_000, jitterMs: 0,
    requestBudget: 100, alertScore: 70, autoQueueScore: 80, seed: [],
    fetcher: { now: () => clock, fetch: async () => new Response(JSON.stringify({ jobs: jobs() })) },
    enqueueRun: async (id) => void runs.push(id),
    mailer: { send: async (m) => void sent.push(m) }, mailFrom: "alerts@applyos.local",
    ...extra,
  };
  return { d, sent, runs };
}

describe("runJobFeed", () => {
  it("alerts once per posting across cycles and only above the threshold", async () => {
    const { d, sent, runs } = deps(() => [
      job(1),
      job(2, { title: "Senior Software Engineer" }),
      job(3, { first_published: "2026-11-01T00:00:00Z" }),
    ]);
    expect((await runJobFeed(d)).alerts).toBe(1);
    clock = minutes(10);
    expect((await runJobFeed(d)).alerts).toBe(0);
    const feed = await listNotifications(db, userId);
    expect(feed.unread).toBe(1);
    expect(feed.items[0]).toMatchObject({ company: "Acme", title: "Software Engineer, New Grad" });
    // Neither opt-in is on by default.
    expect(sent).toEqual([]);
    expect(runs).toEqual([]);
    // Another user sees nothing.
    const other = (await seedApplication(db)).user.id;
    expect((await listNotifications(db, other)).unread).toBe(0);
  });

  it("pushes one notification per poll that found new matches", async () => {
    const push = vi.fn<NonNullable<JobFeedDeps["push"]>>(async () => ({ sent: 1, removed: 0, failed: 0 }));
    const { d } = deps(() => [job(1)], { push });
    await runJobFeed(d);
    await runJobFeed(d);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0]?.[1]).toMatchObject({ title: "New job match", url: "/jobs" });
  });

  it("does not alert below the alert score", async () => {
    const { d } = deps(() => [job(1)], { alertScore: 101 });
    expect((await runJobFeed(d)).alerts).toBe(0);
  });

  it("emails a digest of title, company and link at most once per 30 minutes", async () => {
    await saveFeedSettings(db, userId, { emailAlerts: true, autoQueue: false });
    let jobs = [job(1)];
    const { d, sent } = deps(() => jobs);
    await runJobFeed(d);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe("Software Engineer, New Grad at Acme\nhttps://boards.greenhouse.io/acme/jobs/1");
    jobs = [job(1), job(2)];
    clock = minutes(10);
    await runJobFeed(d);
    expect(sent).toHaveLength(1);
    clock = minutes(25);
    await runJobFeed(d);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.text).toContain("/jobs/2");
    expect(sent[1]?.text).not.toContain("/jobs/1");
  });

  it("keeps alerts for the next digest when sending fails", async () => {
    await saveFeedSettings(db, userId, { emailAlerts: true, autoQueue: false });
    const { d } = deps(() => [job(1)], { mailer: { send: async () => { throw new Error("smtp down"); } } });
    await runJobFeed(d);
    const [n] = await db.select({ at: notifications.emailedAt }).from(notifications);
    expect(n?.at).toBeNull();
  });

  it("auto-queues only when opted in, within the daily cap, and only once", async () => {
    const jobs = () => [job(1), job(2), job(3)];
    const off = deps(jobs);
    await runJobFeed(off.d);
    expect(off.runs).toEqual([]);
    expect(await getRunsUsedToday(db, userId, clock)).toBe(0);

    await saveFeedSettings(db, userId, { emailAlerts: false, autoQueue: true });
    await setDailyRunCap(db, userId, 2);
    const on = deps(jobs);
    expect((await runJobFeed(on.d)).autoQueued).toBe(2);
    expect((await runJobFeed(on.d)).autoQueued).toBe(0);
    expect(on.runs).toHaveLength(2);
    expect(await getRunsUsedToday(db, userId, clock)).toBe(2);
    const rows = await db.select().from(jobMatches).where(and(eq(jobMatches.userId, userId), eq(jobMatches.status, "QUEUED")));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.autoQueuedAt !== null && r.fitScore !== null)).toBe(true);
  });

  it("neither alerts about nor auto-queues a role outside the saved places", async () => {
    await saveFeedSettings(db, userId, { emailAlerts: false, autoQueue: true });
    const { d, runs } = deps(() => [job(1, { location: { name: "Vienna, VA" } }), job(2, { location: { name: "Seattle, WA" } })]);
    expect(await runJobFeed(d)).toMatchObject({ alerts: 0, autoQueued: 0 });
    expect(runs).toEqual([]);
  });

  it("keeps postings open on 304 and backs off after errors", async () => {
    const first = deps(() => [job(1)]);
    await runJobFeed(first.d);
    clock = minutes(10);
    await runJobFeed(deps(() => [], { fetcher: { now: () => clock, fetch: async () => new Response(null, { status: 304 }) } }).d);
    const [posting] = await db.select().from(jobPostings);
    expect(posting?.closedAt).toBeNull();
    expect(posting?.lastSeenAt).toEqual(clock);

    clock = minutes(10);
    const down = deps(() => [], { fetcher: { now: () => clock, fetch: async () => new Response("", { status: 500 }) } });
    expect((await runJobFeed(down.d)).failed).toBe(1);
    const [source] = await db.select().from(jobSources).where(eq(jobSources.slug, "acme"));
    expect(source?.feedBackoffUntil).toEqual(minutes(10));
    expect((await runJobFeed(down.d)).requests).toBe(0);
    expect((await listWatchCompanies(db, userId))[0]?.lastStatus).toBe("HTTP_ERROR");
    expect(backoffMs(3, 600_000, null, 0)).toBe(2_400_000);
    expect(backoffMs(1, 600_000, 3_600_000, 0)).toBe(3_600_000);
  });

  it("stops at the request budget and runs at most 2 requests per host at once", async () => {
    for (const t of ["b", "c", "d", "e"]) await addWatchCompany(db, userId, `greenhouse:${t}`);
    let active = 0;
    let peak = 0;
    const { d } = deps(() => [], {
      requestBudget: 4,
      fetcher: {
        now: () => clock,
        fetch: async () => {
          peak = Math.max(peak, ++active);
          await new Promise((r) => setTimeout(r, 5));
          active -= 1;
          return new Response(JSON.stringify({ jobs: [] }));
        },
      },
    });
    expect((await runJobFeed(d)).requests).toBe(4);
    expect(peak).toBe(2);
    // The board left out goes first next time.
    expect((await runJobFeed(d)).requests).toBe(4);
  });
});

describe("watchlist", () => {
  it("does not reseed or resuggest removed companies, and discovery only suggests", async () => {
    const [acme] = await listWatchCompanies(db, userId);
    await removeWatchCompany(db, userId, acme!.id);
    expect(await ensureWatchlistSeeded(db, userId, clock)).toBe(false);
    expect(await suggestCompanies(db, userId, [{ ats: "GREENHOUSE", token: "acme", links: 3 }])).toBe(0);
    await addWatchCompany(db, userId, "https://jobs.lever.co/zed/123");
    await runFeedDiscovery({ db, log, fetch: async () => new Response("https://jobs.ashbyhq.com/newco/1") });
    const rows = await listWatchCompanies(db, userId);
    expect(rows.map((r) => [r.token, r.suggested, r.enabled])).toEqual([["newco", true, false], ["zed", false, true]]);
  });
});
