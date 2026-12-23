import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSteps } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { getAnalytics, getShareableSummary, getTimeAssumptions, saveTimeAssumptions } from "./analytics";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

describe("analytics queries", () => {
  it("reads only the user's own rows and keeps their assumptions", async () => {
    const done = { status: "SUBMITTED" as const, startedAt: new Date("2026-12-01T12:00:00Z"), submittedAt: new Date("2026-12-01T12:05:00Z"), company: "Hidden Inc" };
    const mine = await seedApplication(db, done);
    const theirs = await seedApplication(db, done);
    for (const { app } of [mine, theirs]) {
      const base = { userId: app.userId, applicationId: app.id, attempt: 0 };
      await db.insert(runSteps).values([
        { ...base, seq: 1, kind: "OPENED", at: done.startedAt },
        { ...base, seq: 2, kind: "SUBMITTED", at: done.submittedAt, counts: { filled: 9, ai: 1, needsYou: 0, total: 10, you: 0 } },
      ]);
    }
    expect(await getTimeAssumptions(db, mine.user.id)).toEqual({ secondsPerField: 20, overheadSeconds: 180 });
    await saveTimeAssumptions(db, mine.user.id, { secondsPerField: 36, overheadSeconds: 0 });
    await expect(saveTimeAssumptions(db, mine.user.id, { secondsPerField: 0, overheadSeconds: 0 })).rejects.toThrow();

    const a = await getAnalytics(db, mine.user.id);
    expect(a.totals.applications).toBe(1);
    expect(a.medianRunMinutes).toBe(5);
    expect(a.timeSaved.hoursSaved).toBe(0.1);
    expect(a).not.toHaveProperty("referrals");

    const summary = await getShareableSummary(db, mine.user.id);
    expect(JSON.stringify(summary)).not.toMatch(/Hidden|fixtures|@/);
    expect(JSON.stringify(summary)).not.toContain(mine.user.id);
  });
});
