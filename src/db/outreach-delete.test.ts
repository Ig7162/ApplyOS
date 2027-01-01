import { eq } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  approveOutreachDraft,
  claimOutreachForSending,
  createOutreachDraft,
  deleteOutreachDraft,
} from "@/db/outreach-transitions";
import * as schema from "@/db/schema";
import { createTestDb, type TestDb } from "@/test/pglite";
import { processOutreachSend } from "@/worker/processors/outreach-send";

let testDb: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
let owner = "";
let stranger = "";

const input = {
  channel: "EMAIL",
  recruiterName: "Pat Recruiter",
  recruiterEmail: "pat@example.com",
  subject: "Hello",
  generatedMessage: "Hi Pat.",
} as const;

const exists = async (id: string) => (await db.select({ id: schema.outreachDrafts.id }).from(schema.outreachDrafts).where(eq(schema.outreachDrafts.id, id))).length === 1;

async function approved() {
  const draft = await createOutreachDraft(db, owner, "USER", input);
  return approveOutreachDraft(db, owner, { draftId: draft.id, expectedVersion: draft.contentVersion });
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  const [a, b] = await db.insert(schema.users).values([{ email: "a@example.com" }, { email: "b@example.com" }]).returning();
  owner = a!.id;
  stranger = b!.id;
});
afterAll(() => testDb.close());

describe("deleting an outreach draft", () => {
  it("removes the owner's draft and nobody else's", async () => {
    const draft = await createOutreachDraft(db, owner, "USER", input);
    await expect(deleteOutreachDraft(db, stranger, draft.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await exists(draft.id)).toBe(true);
    await deleteOutreachDraft(db, owner, draft.id);
    expect(await exists(draft.id)).toBe(false);
  });

  it("is refused while the message is being sent", async () => {
    const draft = await approved();
    await claimOutreachForSending(db, draft.id, draft.contentVersion);
    await expect(deleteOutreachDraft(db, owner, draft.id)).rejects.toMatchObject({ code: "ILLEGAL_TRANSITION" });
    expect(await exists(draft.id)).toBe(true);
  });

  it("makes a send that was already queued do nothing", async () => {
    const draft = await approved();
    await deleteOutreachDraft(db, owner, draft.id);
    const send = vi.fn();
    const result = await processOutreachSend(
      { data: { draftId: draft.id, version: draft.contentVersion } },
      { db, mailer: { send }, log: pino({ level: "silent" }), fromAddress: "no-reply@example.com", bccSelf: false },
    );
    expect(result).toBe("SKIPPED");
    expect(send).not.toHaveBeenCalled();
  });
});
