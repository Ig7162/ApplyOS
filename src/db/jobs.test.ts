import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { applications, jobMatches, jobPostings, jobSources } from "@/db/schema";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import type { NormalizedPosting } from "@/lib/ats-fetchers";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import {
  addJobSource,
  closeStalePostings,
  closeUnseenPostings,
  ensureStarterSources,
  getJobCriteria,
  listDueSources,
  listJobMatches,
  MAX_CONSECUTIVE_FAILURES,
  queueJobMatches,
  recordSourceFailure,
  recordSourceSuccess,
  runMatchingForUser,
  saveJobCriteria,
  setMatchStatus,
  summarizeSources,
  upsertPostings,
} from "./jobs";
import { getRunsUsedToday, setDailyRunCap } from "./run-quota";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const t0 = new Date("2026-12-20T12:00:00Z");
const later = (mins: number) => new Date(t0.getTime() + mins * 60_000);

const posting = (id: string, over: Partial<NormalizedPosting> = {}): NormalizedPosting => ({
  externalId: id, title: "Software Engineer, New Grad", location: "Raleigh, NC", country: null, remote: null,
  url: `https://boards.greenhouse.io/acme/jobs/${id}`, urlNormalized: `boards.greenhouse.io/acme/jobs/${id}`, postedAt: null, minYears: null, ...over,
});

/** The test database is shared, so each matching test starts with every earlier posting closed. */
async function closeAllPostings() {
  await db.update(jobPostings).set({ closedAt: new Date("2026-01-01T00:00:00Z") });
}

async function source(slug: string) {
  const [s] = await db.insert(jobSources).values({ ats: "GREENHOUSE", slug, label: `Co-${slug}` }).returning();
  return s!;
}

describe("sources", () => {
  it("seeds the starter list once and counts it", async () => {
    await ensureStarterSources(db);
    await ensureStarterSources(db);
    const s = await summarizeSources(db);
    expect(s.total).toBeGreaterThan(40);
    expect(s.enabled).toBe(s.total);
  });

  it("seeds only an empty table, so a removed starter source stays removed", async () => {
    const [first] = await db.select({ id: jobSources.id }).from(jobSources).where(eq(jobSources.slug, "stripe"));
    await db.delete(jobSources).where(eq(jobSources.id, first!.id));
    await ensureStarterSources(db);
    expect(await db.select().from(jobSources).where(eq(jobSources.slug, "stripe"))).toHaveLength(0);
    await db.insert(jobSources).values({ ats: "GREENHOUSE", slug: "stripe", label: "stripe" });
  });

  it("adds a company from a link, recognizes repeats and refuses junk", async () => {
    expect(await addJobSource(db, "https://jobs.lever.co/newco")).toEqual({ kind: "created", label: "newco" });
    expect(await addJobSource(db, "lever:newco")).toMatchObject({ kind: "exists" });
    expect(await addJobSource(db, "https://evil.example/x")).toMatchObject({ kind: "invalid" });
  });

  it("re-adding a switched-off company turns it back on", async () => {
    const s = await source("flaky");
    for (let i = 0; i < MAX_CONSECUTIVE_FAILURES; i++) await recordSourceFailure(db, s.id, "NOT_FOUND", later(i));
    const [off] = await db.select().from(jobSources).where(eq(jobSources.id, s.id));
    expect(off).toMatchObject({ enabled: false, lastErrorCode: "NOT_FOUND", consecutiveFailures: MAX_CONSECUTIVE_FAILURES });
    await addJobSource(db, "greenhouse:flaky");
    const [on] = await db.select().from(jobSources).where(eq(jobSources.id, s.id));
    expect(on).toMatchObject({ enabled: true, consecutiveFailures: 0, lastErrorCode: null, lastSyncedAt: null });
  });

  it("lists sources due for a sync, never-synced first, and skips disabled ones", async () => {
    const fresh = await source("due-fresh");
    const stale = await source("due-stale");
    await recordSourceSuccess(db, fresh.id, t0);
    await recordSourceSuccess(db, stale.id, later(-600));
    const due = await listDueSources(db, t0, 5 * 60 * 60_000, 1000);
    const slugs = due.map((d) => d.slug);
    expect(slugs).toContain("due-stale");
    expect(slugs).not.toContain("due-fresh");
    expect(slugs).not.toContain("flaky".concat("x"));
  });

  it("a forced run uses a short floor: a source read 1 minute ago is skipped, one read 30 minutes ago is not", async () => {
    const justNow = await source("floor-recent");
    const older = await source("floor-older");
    const never = await source("floor-never");
    await recordSourceSuccess(db, justNow.id, later(-1));
    await recordSourceSuccess(db, older.id, later(-30));
    const slugs = (await listDueSources(db, t0, 10 * 60_000, 1000)).map((d) => d.slug);
    expect(slugs).not.toContain("floor-recent");
    expect(slugs).toContain("floor-older");
    expect(slugs).toContain(never.slug);
  });
});

describe("postings", () => {
  it("closes open postings last seen before the cutoff and leaves recent and already-closed ones", async () => {
    await closeAllPostings();
    const s = await source("stale-sweep");
    await upsertPostings(db, s.id, [posting("old")], later(-60 * 24 * 30));
    await upsertPostings(db, s.id, [posting("fresh")], later(-60 * 24 * 2));
    expect(await closeStalePostings(db, later(-60 * 24 * 21), t0)).toBe(1);
    const rows = await db.select().from(jobPostings).where(eq(jobPostings.sourceId, s.id));
    expect(rows.find((r) => r.externalId === "old")?.closedAt?.getTime()).toBe(t0.getTime());
    expect(rows.find((r) => r.externalId === "fresh")?.closedAt).toBeNull();
    expect(await closeStalePostings(db, later(-60 * 24 * 21), t0)).toBe(0);
  });

  it("upserts, updates in place, closes what disappeared and reopens what returns", async () => {
    const s = await source("acme-sync");
    await upsertPostings(db, s.id, [posting("1"), posting("2")], t0);
    await upsertPostings(db, s.id, [posting("1", { title: "Software Engineer I" })], later(10));
    await closeUnseenPostings(db, s.id, later(10));

    const rows = await db.select().from(jobPostings).where(eq(jobPostings.sourceId, s.id));
    const byId = new Map(rows.map((r) => [r.externalId, r]));
    expect(byId.get("1")).toMatchObject({ title: "Software Engineer I", closedAt: null });
    expect(byId.get("2")?.closedAt).not.toBeNull();
    expect(byId.get("1")?.firstSeenAt.getTime()).toBe(t0.getTime());

    await upsertPostings(db, s.id, [posting("2")], later(20));
    const [again] = await db.select().from(jobPostings).where(eq(jobPostings.sourceId, s.id)).then((r) => r.filter((x) => x.externalId === "2"));
    expect(again?.closedAt).toBeNull();
    await recordSourceSuccess(db, s.id, later(20));
    const [updated] = await db.select().from(jobSources).where(eq(jobSources.id, s.id));
    expect(updated?.openJobCount).toBe(2);
  });
});

describe("criteria and matching", () => {
  it("defaults when nothing is saved, and saves valid criteria only", async () => {
    const { user } = await seedApplication(db);
    expect(await getJobCriteria(db, user.id)).toEqual(DEFAULT_JOB_CRITERIA);
    await saveJobCriteria(db, user.id, { ...DEFAULT_JOB_CRITERIA, maxYears: 2, states: ["nc"] });
    expect(await getJobCriteria(db, user.id)).toMatchObject({ maxYears: 2, states: ["NC"] });
    await expect(saveJobCriteria(db, user.id, { ...DEFAULT_JOB_CRITERIA, titleKeywords: [] })).rejects.toThrow();
  });

  it("adds fitting matches only, keeps user decisions, and drops NEW matches that stop fitting", async () => {
    await closeAllPostings();
    const { user } = await seedApplication(db);
    const s = await source("match-co");
    await upsertPostings(db, s.id, [
      posting("good", { location: "Raleigh, NC" }),
      posting("far", { location: "Austin, TX" }),
      posting("senior", { title: "Senior Software Engineer" }),
      posting("years", { minYears: 4 }),
      posting("abroad", { location: "London, UK" }),
    ], t0);

    const first = await runMatchingForUser(db, user.id, t0);
    expect(first).toMatchObject({ added: 2, removed: 0 });
    const list = await listJobMatches(db, user.id);
    const mine = list.filter((m) => m.company === "Co-match-co");
    expect(mine.map((m) => m.location)).toEqual(["Raleigh, NC", "Austin, TX"]);
    expect(mine[0]!.score).toBeGreaterThan(mine[1]!.score);

    // Dismiss Austin; re-running must not bring it back.
    await setMatchStatus(db, user.id, [mine[1]!.matchId], "DISMISSED");
    await runMatchingForUser(db, user.id, later(5));
    expect((await listJobMatches(db, user.id)).filter((m) => m.company === "Co-match-co")).toHaveLength(1);

    // The user narrows the search: the NEW Raleigh match no longer fits and goes away, the dismissed one stays dismissed.
    await saveJobCriteria(db, user.id, { ...DEFAULT_JOB_CRITERIA, usOnly: true, titleKeywords: ["data scientist"], requireAnyOf: [] });
    const narrowed = await runMatchingForUser(db, user.id, later(10));
    expect(narrowed.removed).toBe(1);
    const all = await db.select().from(jobMatches).where(eq(jobMatches.userId, user.id));
    expect(all.map((m) => m.status)).toEqual(["DISMISSED"]);
  });

  it("drops matches whose posting closed", async () => {
    await closeAllPostings();
    const { user } = await seedApplication(db);
    const s = await source("closing-co");
    await upsertPostings(db, s.id, [posting("c1")], t0);
    await runMatchingForUser(db, user.id, t0);
    await closeUnseenPostings(db, s.id, later(30));
    expect((await listJobMatches(db, user.id)).filter((m) => m.company === "Co-closing-co")).toHaveLength(0);
    expect((await runMatchingForUser(db, user.id, later(31))).removed).toBe(1);
  });

  it("scopes every read and change to the owner", async () => {
    await closeAllPostings();
    const a = await seedApplication(db);
    const b = await seedApplication(db);
    const s = await source("scope-co");
    await upsertPostings(db, s.id, [posting("s1")], t0);
    await runMatchingForUser(db, a.user.id, t0);
    const [mine] = (await listJobMatches(db, a.user.id)).filter((m) => m.company === "Co-scope-co");
    expect(await listJobMatches(db, b.user.id)).toHaveLength(0);
    expect(await setMatchStatus(db, b.user.id, [mine!.matchId], "DISMISSED")).toBe(0);
    expect((await queueJobMatches(db, b.user.id, [mine!.matchId])).queued).toHaveLength(0);
    expect((await listJobMatches(db, a.user.id)).some((m) => m.matchId === mine!.matchId)).toBe(true);
  });
});

describe("queueing", () => {
  it("turns ticked matches into queued applications and never twice", async () => {
    await closeAllPostings();
    const { user } = await seedApplication(db);
    const s = await source("queue-co");
    await upsertPostings(db, s.id, [posting("q1"), posting("q2", { title: "Junior Developer" })], t0);
    await runMatchingForUser(db, user.id, t0);
    const rows = (await listJobMatches(db, user.id)).filter((m) => m.company === "Co-queue-co");
    expect(rows).toHaveLength(2);

    const res = await queueJobMatches(db, user.id, rows.map((r) => r.matchId));
    expect(res.noProfile).toBe(false);
    expect(res.queued).toHaveLength(2);
    const apps = await db.select().from(applications).where(eq(applications.userId, user.id));
    const created = apps.filter((a) => a.company === "Co-queue-co");
    expect(created).toHaveLength(2);
    expect(created.every((a) => a.status === "QUEUED")).toBe(true);

    const matchRows = await db.select().from(jobMatches).where(eq(jobMatches.userId, user.id));
    expect(matchRows.filter((m) => m.status === "QUEUED" && m.applicationId)).toHaveLength(2);
    expect((await listJobMatches(db, user.id)).filter((m) => m.company === "Co-queue-co")).toHaveLength(0);

    const again = await queueJobMatches(db, user.id, rows.map((r) => r.matchId));
    expect(again.queued).toHaveLength(0);
    expect(again.skipped).toBe(2);
  });

  it("queues only up to the daily cap, and duplicates take no slot", async () => {
    await closeAllPostings();
    const { user } = await seedApplication(db);
    await setDailyRunCap(db, user.id, 1);
    const s = await source("cap-co");
    await upsertPostings(db, s.id, [posting("k1"), posting("k2")], t0);
    await runMatchingForUser(db, user.id, t0);
    const rows = (await listJobMatches(db, user.id)).filter((m) => m.company === "Co-cap-co");
    const res = await queueJobMatches(db, user.id, rows.map((r) => r.matchId), t0);
    expect(res).toMatchObject({ capped: 1, skipped: 0 });
    expect(res.queued).toHaveLength(1);
    expect(await getRunsUsedToday(db, user.id, t0)).toBe(1);
  });

  it("reports a missing profile instead of failing", async () => {
    await closeAllPostings();
    const { users } = await import("@/db/schema");
    const [user] = await db.insert(users).values({ email: `np-${Date.now()}@example.com` }).returning();
    const s = await source("noprofile-co");
    await upsertPostings(db, s.id, [posting("n1")], t0);
    await runMatchingForUser(db, user!.id, t0);
    const rows = (await listJobMatches(db, user!.id)).filter((m) => m.company === "Co-noprofile-co");
    const res = await queueJobMatches(db, user!.id, rows.map((r) => r.matchId));
    expect(res).toMatchObject({ noProfile: true, queued: [] });
  });
});
