import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FORM_COPIES_PER_ATS } from "@/domain/form-copy";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { countFormCopies, deleteOldFormCopies, listFormCopies, saveFormCopy, type FormCopyRow } from "./form-copies";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => {
  await ctx.close();
});

const row = (signature: string, over: Partial<FormCopyRow> = {}): FormCopyRow => ({
  ats: "greenhouse", host: "boards.greenhouse.io", hostFamily: "greenhouse", signature, fields: [{ label: "Name", kind: "text", required: true }], html: "<p>a</p>", ...over,
});
const at = (day: number) => new Date(Date.UTC(2026, 0, day));

describe("form copies", () => {
  it("keeps one per site family and form, the newest few per ATS, for their owner only", async () => {
    const { user } = await seedApplication(db);
    const other = await seedApplication(db);
    await saveFormCopy(db, user.id, row("same"), at(1));
    await saveFormCopy(db, user.id, row("same", { html: "<p>newer</p>" }), at(2));
    expect(await listFormCopies(db, user.id)).toMatchObject([{ html: "<p>newer</p>", capturedAt: at(2) }]);
    for (let i = 0; i < FORM_COPIES_PER_ATS; i++) await saveFormCopy(db, user.id, row(`s${i}`), at(3 + i));
    await saveFormCopy(db, user.id, row("same", { ats: "lever", hostFamily: "lever" }), at(1));
    const kept = await listFormCopies(db, user.id);
    expect(kept.filter((r) => r.ats === "greenhouse")).toHaveLength(FORM_COPIES_PER_ATS);
    expect(kept.map((r) => r.signature)).not.toContain(undefined);
    expect(kept.filter((r) => r.ats === "greenhouse" && r.signature === "same")).toEqual([]);
    expect(kept.filter((r) => r.ats === "lever")).toHaveLength(1);
    expect(await countFormCopies(db, other.user.id)).toBe(0);
  });

  it("keeps what failed on a form through a later look, and counts failed forms apart from looks", async () => {
    const { user } = await seedApplication(db);
    const failures = [{ label: "Team", kind: "combobox", required: true, outcome: "DEGRADED:NO_OPTION" }];
    await saveFormCopy(db, user.id, row("failed", { failures }), at(1));
    await saveFormCopy(db, user.id, row("failed", { html: "<p>looked</p>" }), at(2));
    for (let i = 0; i < FORM_COPIES_PER_ATS + 1; i++) await saveFormCopy(db, user.id, row(`look${i}`), at(3 + i));
    const kept = await listFormCopies(db, user.id);
    expect(kept).toHaveLength(FORM_COPIES_PER_ATS + 1);
    expect(kept.find((r) => r.signature === "failed")).toMatchObject({ html: "<p>looked</p>", failures });
  });

  it("deletes copies after 90 days", async () => {
    const { user } = await seedApplication(db);
    await saveFormCopy(db, user.id, row("old"), new Date(Date.now() - 91 * 86_400_000));
    await saveFormCopy(db, user.id, row("new"), new Date(Date.now() - 89 * 86_400_000));
    await deleteOldFormCopies(db);
    expect((await listFormCopies(db, user.id)).map((r) => r.signature)).toEqual(["new"]);
  });
});
