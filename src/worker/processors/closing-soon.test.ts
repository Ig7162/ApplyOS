import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import pino from "pino";
import { estimateByUrl, lifetimeHistory } from "@/db/closing-soon";
import { retryApplication } from "@/db/applications";
import { applications, jobPostings, jobSources, users } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { runClosingSoon, type WaitingJob } from "./closing-soon";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await db.delete(users);
  await db.delete(jobSources);
});

const DAY = 24 * 60 * 60_000;
const NOW = new Date("2026-12-23T12:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
let n = 0;

async function source() {
  n += 1;
  const [s] = await db.insert(jobSources).values({ ats: "GREENHOUSE", slug: `co${n}`, label: "Co" }).returning();
  return s.id;
}
async function posting(sourceId: string, url: string, openDays: number, closedDaysAgo?: number) {
  n += 1;
  const closedAt = closedDaysAgo === undefined ? null : ago(closedDaysAgo);
  await db.insert(jobPostings).values({
    sourceId, externalId: String(n), title: "Engineer", url: `https://example.com/${n}`, urlNormalized: url,
    postedAt: ago(openDays), firstSeenAt: ago(openDays), lastSeenAt: closedAt ?? NOW, closedAt,
  });
}
/** Five postings that each stayed up `lived` days. */
async function historyFor(sourceId: string, lived: number) {
  for (let i = 0; i < 5; i++) await posting(sourceId, `old/${sourceId}/${i}`, 40 + lived, 40);
}
function job(state: string, priority: number) {
  const j = { priority, getState: vi.fn(async () => state), changePriority: vi.fn(async () => {}), remove: vi.fn(async () => {}) };
  return j satisfies WaitingJob;
}
const run = (jobs: Record<string, WaitingJob>) =>
  runClosingSoon({ db, log: pino({ level: "silent" }), now: () => NOW, queue: { getJob: async (id) => jobs[id] } });
const row = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0];

describe("closing-soon history", () => {
  it("takes the median per source and overall, and caps a late staleness close", async () => {
    const a = await source();
    const b = await source();
    await historyFor(a, 12);
    await historyFor(b, 20);
    n += 1;
    // Seen last 30 days ago, swept today: lived about 2 days past that, not 30.
    await db.insert(jobPostings).values({ sourceId: b, externalId: "swept", title: "t", url: "https://example.com/swept", urlNormalized: "swept", postedAt: ago(50), firstSeenAt: ago(50), lastSeenAt: ago(30), closedAt: NOW });
    const h = await lifetimeHistory(db);
    expect(h.bySource.get(a)).toEqual({ samples: 5, medianDays: 12 });
    expect(h.bySource.get(b)?.samples).toBe(6);
    expect(h.bySource.get(b)?.medianDays).toBe(20);
    expect(h.global?.samples).toBe(11);
  });
});

describe("runClosingSoon", () => {
  it("re-ranks waiting jobs, leaves active and fast-lane ones right", async () => {
    const s = await source();
    await historyFor(s, 12);
    const old = (await seedApplication(db)).app;
    const running = (await seedApplication(db)).app;
    const fast = (await seedApplication(db, { fastLane: true })).app;
    for (const a of [old, running, fast]) await posting(s, a.jobUrlNormalized, 11);
    const jobs = { [old.id]: job("delayed", 10), [running.id]: job("active", 10), [fast.id]: job("prioritized", 1) };
    expect(await run(jobs)).toEqual({ reprioritized: 1, closed: 0 });
    expect(jobs[old.id].changePriority).toHaveBeenCalledWith({ priority: 3 });
    expect(jobs[running.id].changePriority).not.toHaveBeenCalled();
    expect(jobs[fast.id].changePriority).not.toHaveBeenCalled();
  });

  it("fails only never-started runs whose posting closed a day ago, and not after a retry", async () => {
    const s = await source();
    const dead = await seedApplication(db);
    const recent = (await seedApplication(db)).app;
    const started = (await seedApplication(db, { startedAt: ago(3), attemptCount: 1 })).app;
    await posting(s, dead.app.jobUrlNormalized, 10, 2);
    await posting(s, recent.jobUrlNormalized, 10, 0.5);
    await posting(s, started.jobUrlNormalized, 10, 2);
    const jobs = { [dead.app.id]: job("delayed", 10) };
    expect((await run(jobs)).closed).toBe(1);
    expect(jobs[dead.app.id].remove).toHaveBeenCalled();
    expect(await row(dead.app.id)).toMatchObject({ status: "FAILED", failureCode: "POSTING_CLOSED" });
    expect((await row(recent.id)).status).toBe("QUEUED");
    expect((await row(started.id)).status).toBe("QUEUED");

    await retryApplication(db, dead.user.id, dead.app.id);
    expect((await run({})).closed).toBe(0);
    expect((await row(dead.app.id)).status).toBe("QUEUED");
  });

  it("has nothing for a URL with no posting", async () => {
    expect((await estimateByUrl(db, ["nowhere"], NOW)).size).toBe(0);
  });
});
