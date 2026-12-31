import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { DEFAULT_DAILY_RUN_CAP, getDailyRunCap, getRunsUsedToday, setDailyRunCap, withRunSlot } from "./run-quota";
import { countAwaitingReview, getReviewQueue, listUnfinished } from "./review-queue";
import { transitionApplication } from "./application-transitions";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const now = new Date("2026-12-22T12:00:00Z");
const take = (userId: string, ok = true, at = now) => withRunSlot(db, userId, at, async () => ok, (v) => v);

describe("daily run cap", () => {
  it("defaults to 25, stops at the cap and resets the next UTC day", async () => {
    const { user } = await seedApplication(db);
    expect(await getDailyRunCap(db, user.id)).toBe(DEFAULT_DAILY_RUN_CAP);
    await setDailyRunCap(db, user.id, "2");
    expect((await take(user.id)).allowed).toBe(true);
    expect((await take(user.id)).allowed).toBe(true);
    expect(await take(user.id)).toEqual({ allowed: false, cap: 2 });
    expect((await take(user.id, true, new Date("2026-12-23T00:00:01Z"))).allowed).toBe(true);
    await expect(setDailyRunCap(db, user.id, 0)).rejects.toThrow();
  });

  it("gives the slot back when nothing was queued or it threw, per user", async () => {
    const a = await seedApplication(db);
    const b = await seedApplication(db);
    await take(a.user.id, false);
    await expect(withRunSlot(db, a.user.id, now, async () => Promise.reject(new Error("boom")), () => true)).rejects.toThrow("boom");
    expect(await getRunsUsedToday(db, a.user.id, now)).toBe(0);
    await take(a.user.id);
    expect(await getRunsUsedToday(db, a.user.id, now)).toBe(1);
    expect(await getRunsUsedToday(db, b.user.id, now)).toBe(0);
  });
});

describe("review queue", () => {
  it("splits the owner's runs by state and hides other users'", async () => {
    const mine = await seedApplication(db);
    const other = await seedApplication(db);
    await transitionApplication(db, { id: mine.app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
    await transitionApplication(db, { id: mine.app.id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "FINAL_REVIEW" });

    const q = await getReviewQueue(db, mine.user.id);
    expect(q.awaiting).toMatchObject([{ id: mine.app.id, reason: "FINAL_REVIEW", counts: null }]);
    expect(q.running).toEqual([]);
    expect(q.queued).toEqual([]);
    expect(await countAwaitingReview(db, mine.user.id)).toBe(1);
    expect((await getReviewQueue(db, other.user.id)).queued.map((x) => x.id)).toEqual([other.app.id]);
    expect(await countAwaitingReview(db, other.user.id)).toBe(0);
  });

  it("lists what didn't finish in the last week, not discarded or saved ones", async () => {
    const end = async (failureCode: "RUNNER_LOST" | "CANCELLED" | "PREPARED") => {
      const s = await seedApplication(db);
      await transitionApplication(db, { id: s.app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
      await transitionApplication(db, { id: s.app.id, from: "RUNNING", to: "FAILED", actor: "WORKER", failureCode, failureReason: "x" });
      return s;
    };
    const lost = await end("RUNNER_LOST");
    expect(await listUnfinished(db, lost.user.id)).toMatchObject([{ id: lost.app.id, failureCode: "RUNNER_LOST" }]);
    expect(await listUnfinished(db, lost.user.id, new Date(Date.now() + 8 * 24 * 60 * 60_000))).toEqual([]);
    expect(await listUnfinished(db, (await end("CANCELLED")).user.id)).toEqual([]);
    expect(await listUnfinished(db, (await end("PREPARED")).user.id)).toEqual([]);
  });
});
