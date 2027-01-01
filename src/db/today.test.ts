import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applications, candidateProfiles, jobMatches, jobPostings, jobSources, pushSubscriptions, runReports, userSettings } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { closeChecklist, countNewMatches, getDoneToday, getFirstWeekFacts, getTodayMarks, markVisit } from "./today";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

const now = new Date("2027-01-01T18:00:00Z");
const hoursAgo = (n: number) => new Date(now.getTime() - n * 3_600_000);

describe("visit marks", () => {
  it("keeps one user's visits apart from another's", async () => {
    const mine = await seedApplication(db);
    const theirs = await seedApplication(db);
    await markVisit(db, mine.user.id, hoursAgo(10));
    await markVisit(db, mine.user.id, now);
    expect(await getTodayMarks(db, mine.user.id)).toEqual({ seenAt: now, sinceAt: hoursAgo(10), checklistDoneAt: null });
    expect(await getTodayMarks(db, theirs.user.id)).toEqual({ seenAt: null, sinceAt: null, checklistDoneAt: null });
    await closeChecklist(db, mine.user.id, now);
    expect((await getTodayMarks(db, mine.user.id)).checklistDoneAt).toEqual(now);
    expect((await getTodayMarks(db, mine.user.id)).seenAt).toEqual(now);
  });
});

describe("countNewMatches", () => {
  it("counts this user's new, open matches since then", async () => {
    const mine = await seedApplication(db);
    const theirs = await seedApplication(db);
    const [source] = await db.insert(jobSources).values({ ats: "GREENHOUSE", slug: "today", label: "Today Co" }).returning();
    const add = async (n: number, userId: string, createdAt: Date, over: { status?: "NEW" | "DISMISSED"; closedAt?: Date } = {}) => {
      const [posting] = await db.insert(jobPostings).values({ sourceId: source!.id, externalId: `t${n}`, url: `https://x.example.com/${n}`, urlNormalized: `x.example.com/${n}`, title: "Engineer", closedAt: over.closedAt ?? null }).returning();
      await db.insert(jobMatches).values({ userId, postingId: posting!.id, score: 50, status: over.status ?? "NEW", createdAt });
    };
    await add(1, mine.user.id, hoursAgo(1));
    await add(2, mine.user.id, hoursAgo(20));
    await add(3, mine.user.id, hoursAgo(1), { status: "DISMISSED" });
    await add(4, mine.user.id, hoursAgo(1), { closedAt: now });
    await add(5, theirs.user.id, hoursAgo(1));
    expect(await countNewMatches(db, mine.user.id, hoursAgo(5))).toBe(1);
  });
});

describe("getDoneToday", () => {
  it("counts today's submissions, filled forms and added jobs", async () => {
    const mine = await seedApplication(db, { createdAt: hoursAgo(1), status: "SUBMITTED", submittedAt: hoursAgo(1) });
    await db.insert(runReports).values({ applicationId: mine.app.id, userId: mine.user.id, attempt: 1, entries: [], counts: { filled: 4, ai: 0, needsYou: 0, skipped: 0 }, createdAt: hoursAgo(1) });
    await seedApplication(db, { createdAt: hoursAgo(1) });
    expect(await getDoneToday(db, mine.user.id, now)).toEqual({ submitted: 1, filled: 1, added: 1 });
    expect(await getDoneToday(db, mine.user.id, new Date(now.getTime() + 2 * 86_400_000))).toEqual({ submitted: 0, filled: 0, added: 0 });
  });
});

describe("getFirstWeekFacts", () => {
  it("reads each step from the user's own rows", async () => {
    const mine = await seedApplication(db);
    const theirs = await seedApplication(db);
    expect(await getFirstWeekFacts(db, mine.user.id, { push: true })).toEqual({ resume: false, basics: false, search: false, queued: true, reviewed: false, alerts: false });

    await db.update(candidateProfiles).set({
      baseResumeKey: "resumes/a/b.pdf",
      resumeData: { schemaVersion: 1, basics: { fullName: "T", email: "t@example.com", phone: "555", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
    }).where(eq(candidateProfiles.userId, mine.user.id));
    await db.insert(pushSubscriptions).values({ userId: mine.user.id, endpoint: "https://fcm.googleapis.com/x", p256dh: "a", auth: "b" });
    await db.update(applications).set({ status: "SUBMITTED", submittedAt: now }).where(eq(applications.id, mine.app.id));

    expect(await getFirstWeekFacts(db, mine.user.id, { push: true })).toMatchObject({ resume: true, basics: true, reviewed: true, alerts: true });
    expect(await getFirstWeekFacts(db, theirs.user.id, { push: false })).toMatchObject({ resume: false, reviewed: false, alerts: null });
    expect(await db.select().from(userSettings).where(eq(userSettings.userId, theirs.user.id))).toEqual([]);
  });
});
