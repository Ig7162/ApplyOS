import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { applications, runReports } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import { parseEeoKey, type EeoKeyring } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { compareWithSeen, deleteOldRunReports, getRunReport, listReportCounts, markReportSeen, saveRunReport } from "./run-reports";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

const keyring: EeoKeyring = { current: parseEeoKey("a".repeat(64)), previous: [] };
const entries = [
  reportEntry({ label: "Why us?", kind: "textarea", required: true, outcome: "AI_DRAFT", source: "ai", value: "Sentinel draft" }),
  reportEntry({ label: "Start", kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" }),
];
const stored = async (applicationId: string) => db.select().from(runReports).where(eq(runReports.applicationId, applicationId));

describe("run reports", () => {
  it("round-trips encrypted, upserts per attempt, and is invisible to another user", async () => {
    const { user, app } = await seedApplication(db);
    const other = await seedApplication(db);
    const save = { userId: user.id, applicationId: app.id, attempt: 0, entries };
    expect(await saveRunReport(db, save, keyring)).toBe(true);
    expect(await saveRunReport(db, save, keyring)).toBe(true);
    const rows = await stored(app.id);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]?.entries)).not.toMatch(/Sentinel|Why us/);

    const mine = await getRunReport(db, user.id, app.id, keyring);
    expect(mine).toMatchObject({ readable: true, valuesStored: true, view: { counts: { filled: 0, ai: 1, needsYou: 1, skipped: 0 } } });
    expect(mine?.readable && mine.view.ai[0]?.value).toBe("Sentinel draft");
    expect(await getRunReport(db, other.user.id, app.id, keyring)).toBeNull();
    expect(await listReportCounts(db, other.user.id, [app.id])).toEqual(new Map());
    expect((await listReportCounts(db, user.id, [app.id])).get(app.id)?.ai).toBe(1);

    // Another user can neither write nor overwrite it.
    expect(await saveRunReport(db, { ...save, userId: other.user.id, entries: [] }, keyring)).toBe(false);
    expect((await stored(app.id))[0]?.userId).toBe(user.id);

    expect(await getRunReport(db, user.id, app.id, null)).toMatchObject({ readable: false, counts: { ai: 1 } });
  });

  it("without a key stores no values", async () => {
    const { user, app } = await seedApplication(db);
    await saveRunReport(db, { userId: user.id, applicationId: app.id, attempt: 0, entries }, null);
    expect(JSON.stringify((await stored(app.id))[0]?.entries)).not.toContain("Sentinel");
    const report = await getRunReport(db, user.id, app.id, null);
    expect(report).toMatchObject({ readable: true, valuesStored: false });
    expect(report?.readable && report.view.ai[0]).toMatchObject({ label: "Why us?" });
  });

  it("compares a form filled again with what the user last looked at", async () => {
    const { user, app } = await seedApplication(db);
    const other = await seedApplication(db);
    const answer = (value: string) => [reportEntry({ label: "Why us?", kind: "textarea", required: true, outcome: "AI_DRAFT", source: "ai", value })];
    const save = async (attempt: number, value: string) => {
      await saveRunReport(db, { userId: user.id, applicationId: app.id, attempt, entries: answer(value) }, keyring);
      await db.update(applications).set({ attemptCount: attempt }).where(eq(applications.id, app.id));
      const report = await getRunReport(db, user.id, app.id, keyring);
      if (!report) throw new Error("no report");
      return report;
    };
    const compare = async () => compareWithSeen(db, user.id, app.id, await getRunReport(db, user.id, app.id, keyring), keyring);
    const look = async () => markReportSeen(db, user.id, app.id, (await getRunReport(db, user.id, app.id, keyring))!.savedAt, keyring);

    const first = await save(0, "Sentinel one");
    expect(await compare()).toBeNull();
    // Not a report they were shown, not theirs, and nothing without a key.
    expect(await markReportSeen(db, user.id, app.id, new Date(0), keyring)).toBe(false);
    expect(await markReportSeen(db, other.user.id, app.id, first.savedAt, keyring)).toBe(false);
    expect(await markReportSeen(db, user.id, app.id, first.savedAt, null)).toBe(false);
    expect(await look()).toBe(true);
    expect(JSON.stringify((await stored(app.id))[0]?.seen)).not.toMatch(/Sentinel|Why us/);
    // The same page again says nothing.
    expect(await compare()).toBeNull();

    await save(1, "Sentinel one");
    expect(await compare()).toMatchObject({ changes: [], at: expect.any(Date) });
    await save(1, "Sentinel two");
    const changed = { changes: [{ label: "Why us?", before: "Sentinel one", after: "Sentinel two" }] };
    expect(await compare()).toMatchObject(changed);
    // Looking does not wipe the difference from the earlier fill; saving the report again keeps the look.
    expect(await look()).toBe(true);
    expect(await compare()).toMatchObject(changed);
    await save(1, "Sentinel three");
    expect(await compare()).toMatchObject({ changes: [{ before: "Sentinel two", after: "Sentinel three" }] });
    expect(await compareWithSeen(db, other.user.id, app.id, await getRunReport(db, user.id, app.id, keyring), keyring)).toBeNull();
  });

  it("shows only the current attempt, follows the application's deletion and expires after 30 days", async () => {
    const { user, app } = await seedApplication(db);
    await saveRunReport(db, { userId: user.id, applicationId: app.id, attempt: 0, entries }, keyring);
    await db.update(applications).set({ attemptCount: 1 }).where(eq(applications.id, app.id));
    expect(await getRunReport(db, user.id, app.id, keyring)).toBeNull();

    await deleteOldRunReports(db, new Date(Date.now() + 29 * 86_400_000));
    expect(await stored(app.id)).toHaveLength(1);
    await deleteOldRunReports(db, new Date(Date.now() + 31 * 86_400_000));
    expect(await stored(app.id)).toHaveLength(0);

    await saveRunReport(db, { userId: user.id, applicationId: app.id, attempt: 1, entries }, keyring);
    await db.delete(applications).where(eq(applications.id, app.id));
    expect(await stored(app.id)).toHaveLength(0);
  });
});
