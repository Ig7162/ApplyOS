import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applications } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { countSubmittedSince, getReviewCardDetails } from "./review-queue";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

const now = new Date("2026-12-23T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60_000);

describe("countSubmittedSince", () => {
  it("counts only this user's submissions inside the window", async () => {
    const recent = await seedApplication(db);
    const old = await seedApplication(db);
    const set = (id: string, submittedAt: Date) => db.update(applications).set({ status: "SUBMITTED", submittedAt }).where(eq(applications.id, id));
    await set(recent.app.id, daysAgo(2));
    await set(old.app.id, daysAgo(9));

    expect(await countSubmittedSince(db, recent.user.id, daysAgo(7))).toBe(1);
    expect(await countSubmittedSince(db, old.user.id, daysAgo(7))).toBe(0);
  });
});

describe("getReviewCardDetails", () => {
  it("never returns another user's application", async () => {
    const mine = await seedApplication(db);
    const theirs = await seedApplication(db);

    const details = await getReviewCardDetails(db, mine.user.id, [mine.app.id, theirs.app.id]);

    expect([...details.keys()]).toEqual([mine.app.id]);
    expect(details.get(mine.app.id)).toEqual({ jobUrl: mine.app.jobUrl, draftResume: false });
  });
});
