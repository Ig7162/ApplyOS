import { Writable } from "node:stream";
import pino from "pino";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { listNotifications } from "@/db/feed";
import { countJobSources, listDueSources, listJobMatches, saveJobCriteria, upsertPostings } from "@/db/jobs";
import { jobPostings, jobSources } from "@/db/schema";
import { configureTheirStack, ensureTheirStackState, getTheirStackStatus } from "@/db/theirstack";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import type { NormalizedPosting } from "@/lib/ats-fetchers";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { runSimplifyFeed } from "./simplify-feed";
import { runTheirStackFeed, type TheirStackFeedDeps } from "./theirstack-feed";

let ctx: Awaited<ReturnType<typeof createTestDb>> | null = null;
let db: TestDb;
let userId: string;
let clock: Date;
let logged: string;
const KEY = "ts-secret-key-value";
const later = (min: number) => void (clock = new Date(clock.getTime() + min * 60_000));
const log = pino(new Writable({ write: (chunk, _e, done) => { logged += String(chunk); done(); } }));

beforeEach(async () => {
  await ctx?.close();
  ctx = await createTestDb();
  db = ctx.db;
  clock = new Date("2027-01-01T12:00:00Z");
  logged = "";
  userId = (await seedApplication(db)).user.id;
  // One search only, so each poll is one request unless a test says otherwise.
  await saveJobCriteria(db, userId, { ...DEFAULT_JOB_CRITERIA, includeRemote: false });
});
afterAll(async () => ctx?.close());

const job = (id: number, over: Record<string, unknown> = {}) => ({
  id, job_title: "Software Engineer, New Grad", final_url: `https://jobs.lever.co/acme/${id}`, company_object: { name: "Acme" },
  short_location: "Raleigh, NC", country_code: "US", date_posted: "2027-01-01", discovered_at: "2027-01-01T11:00:00", ...over,
});
type Call = { url: string; init: RequestInit; body: Record<string, unknown> };
function deps(answer: (call: Call) => Response, over: Partial<TheirStackFeedDeps> = {}) {
  const calls: Call[] = [];
  const runs: string[] = [];
  const d: TheirStackFeedDeps = {
    db, log, now: () => clock, key: KEY, monthlyCap: 200, intervalMs: 600_000, random: () => 0, alertScore: 70, autoQueueScore: 80,
    fetch: async (url, init) => {
      const call = { url: String(url), init: init!, body: JSON.parse(String(init!.body)) as Record<string, unknown> };
      calls.push(call);
      return answer(call);
    },
    enqueueRun: async (id) => void runs.push(id), mailer: null, mailFrom: "a@applyos.local", ...over,
  };
  return { d, calls, runs };
}
const ok = (...data: unknown[]) => new Response(JSON.stringify({ metadata: {}, data }));
const used = async () => (await getTheirStackStatus(db, clock)).used;
const openPostings = async () => (await db.select().from(jobPostings)).filter((p) => p.closedAt === null);

describe("runTheirStackFeed", () => {
  it("posts to the one host with the key in the header only, and matches and alerts once", async () => {
    const { d, calls, runs } = deps(() => ok(job(1)));
    expect(await runTheirStackFeed(d)).toMatchObject({ outcome: "updated", returned: 1, added: 1, alerts: 1 });
    expect(calls[0]?.url).toBe("https://api.theirstack.com/v1/jobs/search");
    expect(calls[0]?.init).toMatchObject({ method: "POST", redirect: "error", headers: { authorization: `Bearer ${KEY}` } });
    expect(calls[0]?.body).toMatchObject({ discovered_at_gte: "2026-12-31T12:00:00Z", limit: 10 });
    expect(String(calls[0]?.init.body)).not.toContain(KEY);
    expect(logged).not.toContain(KEY);
    expect((await listJobMatches(db, userId)).map((m) => [m.company, m.source, m.theirStack])).toEqual([["Acme", null, true]]);
    expect((await listNotifications(db, userId)).items).toHaveLength(1);
    expect(runs).toEqual([]);
    expect(await used()).toBe(1);
    expect(await countJobSources(db)).toBe(0);
    expect(await listDueSources(db, clock, 0, 10)).toEqual([]);
  });

  it("reads from the last successful read and never asks for a paid job again", async () => {
    let data: unknown[] = [job(1)];
    const { d, calls } = deps(() => ok(...data));
    await runTheirStackFeed(d);
    data = [];
    later(10);
    await runTheirStackFeed(d);
    expect(calls[1]?.body).toMatchObject({ discovered_at_gte: "2027-01-01T11:55:00Z", job_id_not: [1] });
    expect(await used()).toBe(1);
  });

  it("continues a full page from its newest row", async () => {
    const full = Array.from({ length: 10 }, (_, i) => job(i + 1, { discovered_at: `2027-01-01T0${i}:00:00` }));
    let data: unknown[] = full;
    const { d, calls } = deps(() => ok(...data));
    await runTheirStackFeed(d);
    data = [];
    later(10);
    await runTheirStackFeed(d);
    expect(calls[1]?.body.discovered_at_gte).toBe("2027-01-01T09:00:00Z");
  });

  it("stops calling at the monthly cap and starts again next month", async () => {
    let next = 0;
    const { d, calls } = deps((c) => ok(...Array.from({ length: c.body.limit as number }, () => job(++next))), { monthlyCap: 13 });
    await runTheirStackFeed(d);
    later(10);
    await runTheirStackFeed(d);
    expect(calls.map((c) => c.body.limit)).toEqual([10, 3]);
    later(10);
    expect((await runTheirStackFeed(d)).outcome).toBe("cap_reached");
    expect(calls).toHaveLength(2);
    expect(await used()).toBe(13);
    later(31 * 24 * 60);
    await runTheirStackFeed(d);
    expect(calls).toHaveLength(3);
    expect(await used()).toBe(10);
  });

  it("counts rows it throws away, because they were charged", async () => {
    const { d } = deps(() => ok(job(1, { final_url: "https://www.linkedin.com/jobs/view/9" }), job(2, { final_url: null })));
    expect(await runTheirStackFeed(d)).toMatchObject({ returned: 2, added: 0 });
    expect(await used()).toBe(2);
    expect(await openPostings()).toEqual([]);
  });

  it("asks the second search without the first one's ids", async () => {
    await saveJobCriteria(db, userId, DEFAULT_JOB_CRITERIA);
    const { d, calls } = deps((c) => (c.body.workplace_types_or ? ok() : ok(job(1))));
    await runTheirStackFeed(d);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body.job_id_not).toEqual([1]);
  });

  it.each([
    [401, "UNAUTHORIZED", 6 * 60],
    [402, "OUT_OF_CREDITS", 24 * 60],
    [429, "RATE_LIMITED", 10],
  ])("backs off on %i without charging", async (status, code, minutes) => {
    const { d, calls } = deps(() => new Response("no", { status }));
    expect((await runTheirStackFeed(d)).outcome).toBe("failed");
    expect(await getTheirStackStatus(db, clock)).toMatchObject({ errorCode: code, used: 0 });
    later(minutes - 1);
    expect((await runTheirStackFeed(d)).outcome).toBe("backing_off");
    later(2);
    await runTheirStackFeed(d);
    expect(calls).toHaveLength(2);
    expect(logged).not.toContain(KEY);
  });

  it("keeps the credits reserved when it cannot tell whether jobs were billed, and keeps its place", async () => {
    const { d } = deps(() => new Response("<html>"));
    await runTheirStackFeed(d);
    expect(await used()).toBe(10);
    expect((await ensureTheirStackState(db)).cursors).toEqual({});
  });

  it("asks nothing without a saved search", async () => {
    await ctx?.close();
    ctx = await createTestDb();
    db = ctx.db;
    const { d, calls } = deps(() => ok());
    expect((await runTheirStackFeed(d)).outcome).toBe("no_search");
    expect(calls).toEqual([]);
  });

  it("is switched on by the worker, which clears an old backoff", async () => {
    expect((await getTheirStackStatus(db, clock)).enabled).toBe(false);
    const { d } = deps(() => new Response("", { status: 401 }));
    await runTheirStackFeed(d);
    await configureTheirStack(db, true, 50);
    expect(await getTheirStackStatus(db, clock)).toMatchObject({ enabled: true, cap: 50, errorCode: null });
  });
});

describe("merging with roles already known", () => {
  const boardPosting: NormalizedPosting = {
    externalId: "1", title: "Software Engineer, New Grad", location: "Raleigh, NC", country: null, remote: null,
    url: "https://jobs.lever.co/acme/1", urlNormalized: "jobs.lever.co/acme/1", postedAt: new Date("2027-01-01T11:00:00Z"), minYears: null,
  };
  async function board() {
    const [s] = await db.insert(jobSources).values({ ats: "LEVER", slug: "acme", label: "Acme Inc" }).returning({ id: jobSources.id });
    await upsertPostings(db, s!.id, [boardPosting], clock);
  }
  const simplify = () => runSimplifyFeed({
    db, log, now: () => clock, intervalMs: 300_000, random: () => 0, alertScore: 70, autoQueueScore: 80, enqueueRun: async () => {}, mailer: null, mailFrom: "a@applyos.local",
    fetch: async () => new Response('<table><tr><th>Company</th><th>Role</th><th>Location</th><th>Application</th><th>Age</th></tr><tr><td>Acme</td><td>Software Engineer, New Grad</td><td>Raleigh, NC</td><td><a href="https://jobs.lever.co/acme/1/apply">Apply</a></td><td>0d</td></tr></table>'),
  });

  it("only tags a role a company board already has", async () => {
    await board();
    const { d } = deps(() => ok(job(1)));
    await runTheirStackFeed(d);
    expect(await openPostings()).toHaveLength(1);
    expect((await listJobMatches(db, userId)).map((m) => [m.company, m.theirStack])).toEqual([["Acme Inc", true]]);
  });

  it("hands the role to a company board that gets it later", async () => {
    const { d } = deps(() => ok(job(1)));
    await runTheirStackFeed(d);
    await board();
    later(10);
    await simplify();
    expect(await openPostings()).toHaveLength(1);
    const matches = await listJobMatches(db, userId);
    expect(matches.map((m) => [m.ats, m.theirStack, m.source])).toEqual([["LEVER", true, "simplify"]]);
    expect((await listNotifications(db, userId)).items).toHaveLength(1);
  });

  it("is one role with SimplifyJobs in either order", async () => {
    const { d } = deps(() => ok(job(1)));
    await runTheirStackFeed(d);
    later(5);
    await simplify();
    later(5);
    await runTheirStackFeed(d);
    expect(await openPostings()).toHaveLength(1);
    expect((await listJobMatches(db, userId)).map((m) => [m.theirStack, m.source])).toEqual([[true, "simplify"]]);
    expect((await listNotifications(db, userId)).items).toHaveLength(1);
  });
});
