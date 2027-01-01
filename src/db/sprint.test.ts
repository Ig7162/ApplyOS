import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applications, preparedApplications } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { loadSprintSources } from "./sprint";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

describe("loadSprintSources", () => {
  it("offers only this user's waiting jobs", async () => {
    const mine = await seedApplication(db);
    const theirs = await seedApplication(db);
    for (const { app, user } of [mine, theirs]) {
      await db.update(applications).set({ status: "FAILED", failureCode: "PREPARED", failureReason: "parked", failedAt: new Date() }).where(eq(applications.id, app.id));
      await db.insert(preparedApplications).values({ applicationId: app.id, userId: user.id, attempt: 1, reason: "FINAL_REVIEW", needs: [], notes: [], humanTouched: false, autoEligible: false });
    }
    const sources = await loadSprintSources(db, mine.user.id, null);
    const ids = [...sources.ready, ...sources.closing].map((j) => j.applicationId);
    expect(ids).not.toContain(theirs.app.id);
    // Filled but never checked is not "ready", and nothing says the posting closes soon.
    expect(sources.ready).toEqual([]);
    expect(sources.closing).toEqual([]);
  });
});
