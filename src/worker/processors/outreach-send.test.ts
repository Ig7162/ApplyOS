import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approveOutreachDraft, createOutreachDraft, editOutreachDraft, markOutreachSentManually, rejectOutreachDraft } from "@/db/outreach-transitions";
import { outreachDrafts, outreachEvents, users } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { eq } from "drizzle-orm";
import type { Mailer, OutgoingMail } from "../mail/mailer";
import { outreachMessageId, processOutreachSend, senderDisplayName } from "./outreach-send";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const log = pino({ level: "silent" });

function fakeMailer(fail?: unknown): Mailer & { sent: OutgoingMail[] } {
  const sent: OutgoingMail[] = [];
  return {
    sent,
    async send(mail) {
      if (fail !== undefined) throw fail;
      sent.push(mail);
    },
  };
}

const deps = (mailer: Mailer, bccSelf = true) => ({ db, mailer, log, fromAddress: "outreach@example.com", bccSelf });

async function approvedEmail(over: Partial<{ name: string | null }> = {}) {
  const { user } = await seedApplication(db);
  if (over.name !== undefined) {
    await db.update(users).set({ name: over.name }).where(eq(users.id, user.id));
  }
  const draft = await createOutreachDraft(db, user.id, "WORKER", {
    channel: "EMAIL",
    recruiterName: "Pat",
    recruiterEmail: "pat@example.com",
    subject: "Hello",
    generatedMessage: "Generated text",
  });
  const approved = await approveOutreachDraft(db, user.id, { draftId: draft.id, expectedVersion: 1 });
  return { user, draft: approved };
}

const status = async (id: string) => (await db.select().from(outreachDrafts).where(eq(outreachDrafts.id, id)))[0];

describe("processOutreachSend", () => {
  it("sends the approved version once and records SENT", async () => {
    const { user, draft } = await approvedEmail({ name: "Dev User" });
    const mailer = fakeMailer();
    expect(await processOutreachSend({ data: { draftId: draft.id, version: 1 } }, deps(mailer))).toBe("SENT");

    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({
      from: { name: "Dev User", address: "outreach@example.com" },
      replyTo: user.email,
      to: "pat@example.com",
      bcc: user.email,
      subject: "Hello",
      text: "Generated text",
      messageId: `<${draft.id}.v1@example.com>`,
    });
    expect((await status(draft.id))?.status).toBe("SENT");

    // A duplicate job for the same draft sends nothing.
    expect(await processOutreachSend({ data: { draftId: draft.id, version: 1 } }, deps(mailer))).toBe("SKIPPED");
    expect(mailer.sent).toHaveLength(1);
  });

  it("sends the user's edited text, and can leave out the self-copy", async () => {
    const { user, draft } = await approvedEmail();
    // Editing revokes approval, so re-approve the new version.
    await editOutreachDraft(db, user.id, draft.id, { expectedVersion: 1, editedMessage: "Edited text" });
    await approveOutreachDraft(db, user.id, { draftId: draft.id, expectedVersion: 2 });
    const mailer = fakeMailer();
    expect(await processOutreachSend({ data: { draftId: draft.id, version: 2 } }, deps(mailer, false))).toBe("SENT");
    expect(mailer.sent[0]?.text).toBe("Edited text");
    expect(mailer.sent[0]?.bcc).toBeUndefined();
  });

  it("does not send when the draft was edited after the job was queued", async () => {
    const { user, draft } = await approvedEmail();
    await editOutreachDraft(db, user.id, draft.id, { expectedVersion: 1, editedMessage: "Changed my mind" });
    const mailer = fakeMailer();
    expect(await processOutreachSend({ data: { draftId: draft.id, version: 1 } }, deps(mailer))).toBe("SKIPPED");
    expect(mailer.sent).toHaveLength(0);
    expect((await status(draft.id))?.status).toBe("DRAFT");
  });

  it("does not let a stale job send a newer approved version early", async () => {
    const { user, draft } = await approvedEmail();
    await editOutreachDraft(db, user.id, draft.id, { expectedVersion: 1, editedMessage: "v2" });
    await approveOutreachDraft(db, user.id, { draftId: draft.id, expectedVersion: 2 });
    const mailer = fakeMailer();
    expect(await processOutreachSend({ data: { draftId: draft.id, version: 1 } }, deps(mailer))).toBe("SKIPPED");
    expect(mailer.sent).toHaveLength(0);
    expect((await status(draft.id))?.status).toBe("APPROVED");
  });

  it("does not send a rejected draft or one the user sent themselves", async () => {
    const a = await approvedEmail();
    await rejectOutreachDraft(db, a.user.id, a.draft.id);
    const b = await approvedEmail();
    await markOutreachSentManually(db, b.user.id, b.draft.id);
    const mailer = fakeMailer();
    expect(await processOutreachSend({ data: { draftId: a.draft.id, version: 1 } }, deps(mailer))).toBe("SKIPPED");
    expect(await processOutreachSend({ data: { draftId: b.draft.id, version: 1 } }, deps(mailer))).toBe("SKIPPED");
    expect(mailer.sent).toHaveLength(0);
  });

  it("never sends an unapproved draft", async () => {
    const { user } = await seedApplication(db);
    const draft = await createOutreachDraft(db, user.id, "WORKER", {
      channel: "EMAIL",
      recruiterName: "Pat",
      recruiterEmail: "pat@example.com",
      subject: "Hello",
      generatedMessage: "Text",
    });
    const mailer = fakeMailer();
    expect(await processOutreachSend({ data: { draftId: draft.id, version: 1 } }, deps(mailer))).toBe("SKIPPED");
    expect(mailer.sent).toHaveLength(0);
  });

  it("never sends a LinkedIn draft", async () => {
    const { user } = await seedApplication(db);
    const draft = await createOutreachDraft(db, user.id, "WORKER", {
      channel: "LINKEDIN",
      recruiterName: "Sam",
      recruiterLinkedinUrl: "https://www.linkedin.com/in/sam",
      generatedMessage: "Hi",
    });
    await approveOutreachDraft(db, user.id, { draftId: draft.id, expectedVersion: 1 });
    const mailer = fakeMailer();
    expect(await processOutreachSend({ data: { draftId: draft.id, version: 1 } }, deps(mailer))).toBe("SKIPPED");
    expect(mailer.sent).toHaveLength(0);
  });

  it("records FAILED with a safe reason and does not retry", async () => {
    const { draft } = await approvedEmail();
    const error = Object.assign(new Error("550 <pat@example.com> rejected"), { responseCode: 550 });
    const mailer = fakeMailer(error);
    expect(await processOutreachSend({ data: { draftId: draft.id, version: 1 } }, deps(mailer))).toBe("FAILED");

    const row = await status(draft.id);
    expect(row?.status).toBe("FAILED");
    expect(row?.failureReason).toBe("Rejected by the mail server (SMTP 550).");
    expect(row?.failureReason).not.toContain("pat@example.com");
    // The job fires again: the claim fails because the draft is no longer APPROVED.
    expect(await processOutreachSend({ data: { draftId: draft.id, version: 1 } }, deps(fakeMailer()))).toBe("SKIPPED");
  });

  it("writes an audit trail without message text", async () => {
    const { draft } = await approvedEmail();
    await processOutreachSend({ data: { draftId: draft.id, version: 1 } }, deps(fakeMailer()));
    const events = await db.select().from(outreachEvents).where(eq(outreachEvents.draftId, draft.id)).orderBy(outreachEvents.createdAt);
    expect(events.map((e) => `${e.fromStatus ?? "-"}>${e.toStatus}:${e.actor}`)).toEqual([
      "->DRAFT:WORKER",
      "DRAFT>APPROVED:USER",
      "APPROVED>SENDING:WORKER",
      "SENDING>SENT:WORKER",
    ]);
    expect(JSON.stringify(events)).not.toContain("Generated text");
  });
});

describe("helpers", () => {
  it("builds a deterministic Message-ID on the sender's domain", () => {
    expect(outreachMessageId("abc", 2, "outreach@mail.example.com")).toBe("<abc.v2@mail.example.com>");
  });

  it("makes the display name header-safe", () => {
    expect(senderDisplayName('Evil\r\nBcc: x@y.z "quoted"', "a@b.c")).not.toMatch(/[\r\n"]/);
    expect(senderDisplayName(null, "dev@user.test")).toBe("dev");
    expect(senderDisplayName("x".repeat(500), "a@b.c").length).toBe(100);
  });
});
