import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APPROVE_CHANGED, APPROVE_NOT_NOW, approvePrepared, listRefilling } from "@/db/approve";
import { resumePrepared, savePrepared, type SavePrepared } from "@/db/prepared";
import { compareWithSeen, getRunReport, saveRunReport } from "@/db/run-reports";
import { applications } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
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
const entry = (value: string) => reportEntry({ label: "Why us?", kind: "textarea", required: true, outcome: "AI_DRAFT", source: "ai", value });

async function parked(over: Partial<SavePrepared> = {}) {
  const { user, app } = await seedApplication(db);
  await db.update(applications).set({ status: "FAILED", failureCode: "PREPARED", failureReason: "Prepared", failedAt: new Date() }).where(eq(applications.id, app.id));
  await saveRunReport(db, { userId: user.id, applicationId: app.id, attempt: 0, entries: [entry("One")] }, keyring);
  await savePrepared(db, {
    userId: user.id, applicationId: app.id, attempt: 0, reason: "FINAL_REVIEW", humanTouched: false, tailoredResumeId: null, needs: [], notes: [],
    answers: [{ labelKey: "why us", kind: "text", values: ["One"], origin: "rules" }], ...over,
  }, keyring);
  const savedAt = async () => (await getRunReport(db, user.id, app.id, keyring))!.savedAt;
  return { userId: user.id, id: app.id, savedAt };
}
const row = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;

describe("Looks good", () => {
  it("queues the refill and nothing else, and what comes back is compared with what was approved", async () => {
    const p = await parked();
    expect(await approvePrepared(db, p.userId, p.id, await p.savedAt(), keyring)).toMatchObject({ ok: true, id: p.id, attemptCount: 1 });
    expect(await row(p.id)).toMatchObject({ status: "QUEUED", submittedAt: null, approvedAt: expect.any(Date) });
    expect(await listRefilling(db, p.userId)).toMatchObject([{ id: p.id }]);

    await saveRunReport(db, { userId: p.userId, applicationId: p.id, attempt: 1, entries: [entry("Two")] }, keyring);
    const now = await getRunReport(db, p.userId, p.id, keyring);
    expect(await compareWithSeen(db, p.userId, p.id, now, keyring)).toMatchObject({ changes: [{ label: "Why us?", before: "One", after: "Two" }] });
  });

  it("starts nothing for answers that were not on screen, another user, or a second press", async () => {
    const p = await parked();
    const other = await parked();
    expect(await approvePrepared(db, p.userId, p.id, new Date(0), keyring)).toEqual({ ok: false, error: APPROVE_CHANGED });
    expect(await approvePrepared(db, p.userId, p.id, await p.savedAt(), null)).toEqual({ ok: false, error: APPROVE_CHANGED });
    expect(await approvePrepared(db, other.userId, p.id, await p.savedAt(), keyring)).toEqual({ ok: false, error: APPROVE_NOT_NOW });
    expect(await row(p.id)).toMatchObject({ status: "FAILED", approvedAt: null });
    const at = await p.savedAt();
    expect(await approvePrepared(db, p.userId, p.id, at, keyring)).toMatchObject({ ok: true });
    expect(await approvePrepared(db, p.userId, p.id, at, keyring)).toEqual({ ok: false, error: APPROVE_NOT_NOW });
    expect(await listRefilling(db, other.userId)).toEqual([]);
  });

  it("is refused while a question is open, and opening a form the usual way clears it", async () => {
    const asks = await parked({ reason: "UNKNOWN_FIELD", needs: ["GPA"] });
    expect(await approvePrepared(db, asks.userId, asks.id, await asks.savedAt(), keyring)).toEqual({ ok: false, error: APPROVE_NOT_NOW });
    await db.update(applications).set({ approvedAt: new Date() }).where(eq(applications.id, asks.id));
    await resumePrepared(db, asks.userId, asks.id);
    expect((await row(asks.id)).approvedAt).toBeNull();
  });
});
