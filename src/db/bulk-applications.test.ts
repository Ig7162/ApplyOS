import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bulkDiscard, bulkRetry } from "@/db/bulk-applications";
import { listDiscarded, restoreDiscarded, savePrepared, purgeDiscarded, loadPrepared } from "@/db/prepared";
import { sweepQuestionCrops } from "@/db/question-crops";
import { setDailyRunCap } from "@/db/run-quota";
import { retryApplication } from "@/db/applications";
import { applications, preparedApplications, submissions } from "@/db/schema";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

const keyring = { current: parseEeoKey("a".repeat(64)), previous: [] };
const status = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;
const row = async (id: string) => (await db.select().from(preparedApplications).where(eq(preparedApplications.applicationId, id)))[0];
const press = (userId: string, applicationId: string) => db.insert(submissions).values({ userId, applicationId, attempt: 0, gateSnapshot: { reasons: [], labels: [] } });

async function parked() {
  const s = await seedApplication(db);
  await db.update(applications).set({ status: "FAILED", failureCode: "PREPARED", failureReason: "Saved for you", failedAt: new Date() }).where(eq(applications.id, s.app.id));
  await savePrepared(db, {
    userId: s.user.id, applicationId: s.app.id, attempt: 0, reason: "UNKNOWN_FIELD", humanTouched: true, tailoredResumeId: null,
    needs: ["GPA"], notes: [], answers: [{ labelKey: "city", kind: "text", values: ["Raleigh"], origin: "you" }],
  }, keyring);
  return { userId: s.user.id, id: s.app.id };
}

async function failed(code = "AUTOMATION_ERROR") {
  const s = await seedApplication(db);
  await db.update(applications).set({ status: "FAILED", failureCode: code, failureReason: "x", failedAt: new Date() }).where(eq(applications.id, s.app.id));
  return { userId: s.user.id, id: s.app.id };
}

describe("discard and undo", () => {
  it("puts a discarded one back exactly as it was, only for the owner", async () => {
    const p = await parked();
    const other = await parked();
    expect(await bulkDiscard(db, other.userId, [p.id])).toEqual({ discarded: 0, skipped: 1 });
    expect(await bulkDiscard(db, p.userId, [p.id])).toEqual({ discarded: 1, skipped: 0 });
    expect(await loadPrepared(db, p.userId, p.id, keyring)).toBeNull();
    expect((await listDiscarded(db, p.userId)).map((d) => d.id)).toEqual([p.id]);
    expect(await listDiscarded(db, other.userId)).toEqual([]);
    expect(await restoreDiscarded(db, other.userId, [p.id])).toBe(0);
    expect(await restoreDiscarded(db, p.userId, [p.id])).toBe(1);
    expect(await status(p.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED", failureReason: "Saved for you" });
    expect((await loadPrepared(db, p.userId, p.id, keyring))?.answers[0]?.values).toEqual(["Raleigh"]);
    expect(await listDiscarded(db, p.userId)).toEqual([]);
  });

  it("stops offering undo after ten minutes and then removes the answers", async () => {
    const p = await parked();
    await bulkDiscard(db, p.userId, [p.id]);
    const later = new Date(Date.now() + 11 * 60_000);
    expect(await restoreDiscarded(db, p.userId, [p.id], later)).toBe(0);
    expect(await listDiscarded(db, p.userId, later)).toEqual([]);
    expect(await row(p.id)).toBeDefined();
    await purgeDiscarded(db, later);
    expect(await row(p.id)).toBeUndefined();
    expect((await status(p.id)).failureCode).toBe("CANCELLED");
  });

  it("never brings back one with a Submit press, and never bulk discards it", async () => {
    const p = await parked();
    await bulkDiscard(db, p.userId, [p.id]);
    await press(p.userId, p.id);
    expect(await restoreDiscarded(db, p.userId, [p.id])).toBe(0);
    const q = await parked();
    await press(q.userId, q.id);
    expect(await bulkDiscard(db, q.userId, [q.id])).toEqual({ discarded: 0, skipped: 1 });
  });

  it("forgets the saved answers when the discarded one is retried instead", async () => {
    const p = await parked();
    await bulkDiscard(db, p.userId, [p.id]);
    await retryApplication(db, p.userId, p.id);
    expect(await row(p.id)).toBeUndefined();
  });

  it("keeps the question pictures while undo is possible", async () => {
    const p = await parked();
    await bulkDiscard(db, p.userId, [p.id]);
    const removed: string[] = [];
    const store = { listCrops: async () => [{ key: `crops/${p.userId}/${p.id}/0-a.jpg`, modifiedAt: new Date() }], delete: async (k: string) => void removed.push(k) };
    await sweepQuestionCrops(db, store);
    expect(removed).toEqual([]);
    await purgeDiscarded(db, new Date(Date.now() + 11 * 60_000));
    await sweepQuestionCrops(db, store);
    expect(removed).toHaveLength(1);
  });
});

describe("bulk retry", () => {
  it("retries failed ones and leaves anything that may have been sent", async () => {
    const a = await failed();
    const unknown = await failed("SUBMIT_UNKNOWN");
    await db.update(applications).set({ userId: a.userId }).where(eq(applications.id, unknown.id));
    const saved = await parked();
    const result = await bulkRetry(db, a.userId, [a.id, unknown.id, saved.id]);
    expect(result).toMatchObject({ retried: 1, maybeSent: 1, skipped: 1, capped: 0 });
    expect((await status(a.id)).status).toBe("QUEUED");
    expect((await status(unknown.id)).status).toBe("FAILED");

    const pressed = await failed();
    await press(pressed.userId, pressed.id);
    expect(await bulkRetry(db, pressed.userId, [pressed.id])).toMatchObject({ retried: 0, maybeSent: 1 });
  });

  it("stops at the daily run limit", async () => {
    const a = await failed();
    const b = await failed();
    await db.update(applications).set({ userId: a.userId }).where(eq(applications.id, b.id));
    await setDailyRunCap(db, a.userId, 1);
    expect(await bulkRetry(db, a.userId, [a.id, b.id])).toMatchObject({ retried: 1, capped: 1 });
  });
});
