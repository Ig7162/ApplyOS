import { and, eq } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { listNotifications, saveFeedSettings } from "@/db/feed";
import { countJobSources, listDueSources, listJobMatches, saveJobCriteria, setMatchStatus, upsertPostings } from "@/db/jobs";
import { jobMatches, jobPostings, jobSources, notifications } from "@/db/schema";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import type { NormalizedPosting } from "@/lib/ats-fetchers";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { runSimplifyFeed, type SimplifyFeedDeps } from "./simplify-feed";

let ctx: Awaited<ReturnType<typeof createTestDb>> | null = null;
let db: TestDb;
let userId: string;
let clock: Date;
const log = pino({ level: "silent" });
const later = (min: number) => void (clock = new Date(clock.getTime() + min * 60_000));

beforeEach(async () => {
  await ctx?.close();
  ctx = await createTestDb();
  db = ctx.db;
  clock = new Date("2026-12-23T12:00:00Z");
  userId = (await seedApplication(db)).user.id;
  await saveJobCriteria(db, userId, DEFAULT_JOB_CRITERIA);
});
afterAll(async () => ctx?.close());

const url = (id: number) => `https://jobs.lever.co/acme/${id}`;
const row = (id: number, age = "0d", title = "Software Engineer, New Grad") =>
  `<tr><td>Acme</td><td>${title}</td><td>Raleigh, NC</td><td><a href="${url(id)}/apply?ref=Simplify">Apply</a></td><td>${age}</td></tr>`;
const page = (...rows: string[]) => `<table><tr><th>Company</th><th>Role</th><th>Location</th><th>Application</th><th>Age</th></tr>${rows.join("")}</table>`;

function deps(list: () => Response) {
  const runs: string[] = [];
  const calls: (RequestInit | undefined)[] = [];
  const d: SimplifyFeedDeps = {
    db, log, now: () => clock, intervalMs: 300_000, random: () => 0, alertScore: 70, autoQueueScore: 80,
    fetch: async (_url, init) => { calls.push(init); return list(); },
    enqueueRun: async (id) => void runs.push(id), mailer: null, mailFrom: "a@applyos.local",
  };
  return { d, runs, calls };
}
const ok = (body: string, etag = '"1"') => new Response(body, { headers: { etag } });

const boardPosting = (id: number): NormalizedPosting => ({
  externalId: String(id), title: "Software Engineer, New Grad", location: "Raleigh, NC", country: null, remote: null,
  url: url(id), urlNormalized: `jobs.lever.co/acme/${id}`, postedAt: clock, minYears: null,
});
async function boardSource() {
  const [s] = await db.insert(jobSources).values({ ats: "LEVER", slug: "acme", label: "Acme Inc" }).returning({ id: jobSources.id });
  return s!.id;
}
const openPostings = async () => (await db.select().from(jobPostings)).filter((p) => p.closedAt === null);

describe("runSimplifyFeed", () => {
  it("matches and alerts once, tags the match, and stays outside the company source caps", async () => {
    const { d, runs } = deps(() => ok(page(row(1), row(2, "1mo"))));
    expect(await runSimplifyFeed(d)).toMatchObject({ outcome: "updated", added: 2, alerts: 1 });
    later(5);
    expect((await runSimplifyFeed(d)).alerts).toBe(0);
    expect((await listNotifications(db, userId)).items).toMatchObject([{ company: "Acme" }]);
    const matches = await listJobMatches(db, userId);
    expect(matches.map((m) => [m.company, m.source])).toEqual([["Acme", "simplify"], ["Acme", "simplify"]]);
    expect(runs).toEqual([]);
    expect(await countJobSources(db)).toBe(0);
    expect(await listDueSources(db, clock, 0, 10)).toEqual([]);
    const other = (await seedApplication(db)).user.id;
    expect((await listNotifications(db, other)).unread).toBe(0);
    expect(await listJobMatches(db, other)).toEqual([]);
  });

  it("alerts a row added after the first read, whatever age the list gives it", async () => {
    let body = page(row(1, "1mo"));
    const { d } = deps(() => ok(body));
    expect((await runSimplifyFeed(d)).alerts).toBe(0);
    body = page(row(1, "1mo"), row(2, "3d"));
    later(5);
    expect((await runSimplifyFeed(d)).alerts).toBe(1);
  });

  it("queues only when the user opted in", async () => {
    await saveFeedSettings(db, userId, { emailAlerts: false, autoQueue: true });
    const { d, runs } = deps(() => ok(page(row(1))));
    expect((await runSimplifyFeed({ ...d, autoQueueScore: 0 })).autoQueued).toBe(1);
    expect(runs).toHaveLength(1);
  });

  it("sends the ETag back and keeps postings open on 304", async () => {
    let res = () => ok(page(row(1)), '"v1"');
    const { d, calls } = deps(() => res());
    await runSimplifyFeed(d);
    res = () => new Response(null, { status: 304 });
    later(60);
    expect((await runSimplifyFeed(d)).outcome).toBe("unchanged");
    expect(calls[1]?.headers).toMatchObject({ "if-none-match": '"v1"' });
    expect((await openPostings())[0]?.lastSeenAt).toEqual(clock);
  });

  it("backs off after a rate limit", async () => {
    const { d, calls } = deps(() => new Response("", { status: 429, headers: { "retry-after": "3600" } }));
    expect((await runSimplifyFeed(d)).outcome).toBe("failed");
    later(30);
    expect((await runSimplifyFeed(d)).outcome).toBe("backing_off");
    expect(calls).toHaveLength(1);
    later(31);
    await runSimplifyFeed(d);
    expect(calls).toHaveLength(2);
  });

  it("closes rows that leave or turn closed, but not on an unreadable page", async () => {
    let body = page(row(1), row(2));
    const { d } = deps(() => ok(body));
    await runSimplifyFeed(d);
    body = "<p>moved</p>";
    later(5);
    expect((await runSimplifyFeed(d)).outcome).toBe("failed");
    expect(await openPostings()).toHaveLength(2);
    body = page(row(1), `<tr><td>Acme</td><td>x</td><td>y</td><td>🔒</td><td>1d</td></tr>`);
    later(60);
    expect((await runSimplifyFeed(d)).closed).toBe(1);
    expect((await openPostings()).map((p) => p.urlNormalized)).toEqual(["jobs.lever.co/acme/1"]);
  });

  it("only tags a role a company board already has", async () => {
    await upsertPostings(db, await boardSource(), [boardPosting(1)], clock);
    let body = page(row(1));
    const { d } = deps(() => ok(body));
    await runSimplifyFeed(d);
    expect(await openPostings()).toHaveLength(1);
    expect((await listJobMatches(db, userId))[0]).toMatchObject({ company: "Acme Inc", source: "simplify" });
    body = page(row(2));
    later(5);
    await runSimplifyFeed(d);
    const tagged = await db.select().from(jobPostings).where(eq(jobPostings.externalId, "1"));
    expect(tagged[0]).toMatchObject({ simplifyListedAt: null, closedAt: null });
  });

  it("hands over to the board's posting when it arrives later, without a second alert", async () => {
    const { d } = deps(() => ok(page(row(1))));
    await runSimplifyFeed(d);
    const [match] = await db.select().from(jobMatches);
    await setMatchStatus(db, userId, [match!.id], "SAVED");
    await upsertPostings(db, await boardSource(), [boardPosting(1)], clock);
    later(5);
    expect((await runSimplifyFeed(d)).alerts).toBe(0);
    const open = await openPostings();
    expect(open).toHaveLength(1);
    expect(open[0]?.externalId).toBe("1");
    const mine = await db.select().from(jobMatches).where(and(eq(jobMatches.userId, userId), eq(jobMatches.postingId, open[0]!.id)));
    expect(mine).toMatchObject([{ status: "SAVED" }]);
    expect(await db.select().from(notifications)).toHaveLength(1);
  });
});
