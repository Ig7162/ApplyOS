import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createOutreachDraft, approveOutreachDraft } from "@/db/outreach-transitions";
import { outreachDrafts } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { listOwnedOutreachDrafts } from "./outreach-queries";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const email = (name: string) => ({
  channel: "EMAIL" as const,
  recruiterName: name,
  recruiterEmail: `${name.toLowerCase()}@example.com`,
  subject: "Hello",
  generatedMessage: "Hi there",
});

describe("listOwnedOutreachDrafts", () => {
  it("returns only the caller's drafts, with the application's company and role", async () => {
    const a = await seedApplication(db);
    const b = await seedApplication(db);
    await createOutreachDraft(db, a.user.id, "WORKER", { ...email("Pat"), applicationId: a.app.id });
    await createOutreachDraft(db, b.user.id, "WORKER", email("Other"));

    const rows = await listOwnedOutreachDrafts(db, a.user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ recruiterName: "Pat", company: "Acme", role: "Engineer", contentVersion: 1 });
  });

  it("lists drafts needing review before approved ones, newest first within a status", async () => {
    const { user } = await seedApplication(db);
    const first = await createOutreachDraft(db, user.id, "WORKER", email("First"));
    await approveOutreachDraft(db, user.id, { draftId: first.id, expectedVersion: 1 });
    const second = await createOutreachDraft(db, user.id, "WORKER", email("Second"));
    const third = await createOutreachDraft(db, user.id, "WORKER", email("Third"));
    // Drafts created back to back can share a timestamp on a fast machine, so set distinct ones explicitly.
    for (const [draft, minute] of [[first, 1], [second, 2], [third, 3]] as const) {
      await db.update(outreachDrafts).set({ createdAt: new Date(Date.UTC(2026, 11, 20, 12, minute)) }).where(eq(outreachDrafts.id, draft.id));
    }

    const names = (await listOwnedOutreachDrafts(db, user.id)).map((r) => `${r.status}:${r.recruiterName}`);
    expect(names).toEqual(["DRAFT:Third", "DRAFT:Second", "APPROVED:First"]);
  });
});
