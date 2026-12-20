// src/db/outreach-transitions.test.ts
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { effectiveMessage, OutreachTransitionError, type OutreachErrorCode } from "@/domain/outreach-status";
import {
  approveOutreachDraft,
  claimOutreachForSending,
  completeOutreachSend,
  createOutreachDraft,
  editOutreachDraft,
  failOutreachSend,
  markOutreachSentManually,
  rejectOutreachDraft,
  reopenFailedOutreach,
} from "@/db/outreach-transitions";
import * as schema from "@/db/schema";
import { createTestDb, type TestDb } from "@/test/pglite";
import { resumeDataSchema } from "@/db/types";

let testDb: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;

let userA = "";
let userB = "";
let applicationA = "";

async function codeOf(promise: Promise<unknown>): Promise<OutreachErrorCode | "OTHER"> {
  try {
    await promise;
    return "OTHER";
  } catch (error) {
    return error instanceof OutreachTransitionError ? error.code : "OTHER";
  }
}

const emailInput = {
  channel: "EMAIL",
  recruiterName: "Pat Recruiter",
  recruiterEmail: "pat@example.com",
  subject: "Interested in the role",
  generatedMessage: "Hi Pat, I applied last week.",
} as const;

const linkedinInput = {
  channel: "LINKEDIN",
  recruiterName: "Pat Recruiter",
  recruiterLinkedinUrl: "https://www.linkedin.com/in/pat",
  generatedMessage: "Hi Pat, I applied last week.",
} as const;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;

  const [a, b] = await db
    .insert(schema.users)
    .values([{ email: "a@example.com" }, { email: "b@example.com" }])
    .returning();
  if (!a || !b) throw new Error("seed users failed");
  userA = a.id;
  userB = b.id;

  const [profile] = await db
    .insert(schema.candidateProfiles)
    .values({
      userId: userA,
      isDefault: true,
      resumeData: resumeDataSchema.parse({
        schemaVersion: 1,
        basics: { fullName: "A User", email: "a@example.com", location: { country: "US" } },
      }),
    })
    .returning();
  if (!profile) throw new Error("seed profile failed");

  const [app] = await db
    .insert(schema.applications)
    .values({
      userId: userA,
      candidateProfileId: profile.id,
      jobUrl: "https://boards.greenhouse.io/acme/jobs/1",
      jobUrlNormalized: "https://boards.greenhouse.io/acme/jobs/1",
      company: "Acme",
      role: "Engineer",
    })
    .returning();
  if (!app) throw new Error("seed application failed");
  applicationA = app.id;
});

afterAll(async () => {
  await testDb.close();
});

describe("outreach transitions (PGlite)", () => {
  it("runs the email happy path with an audit trail", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", { ...emailInput, applicationId: applicationA });
    expect(draft.status).toBe("DRAFT");
    expect(draft.contentVersion).toBe(1);

    const approved = await approveOutreachDraft(db, userA, { draftId: draft.id, expectedVersion: 1 });
    expect(approved.status).toBe("APPROVED");
    expect(approved.approvedVersion).toBe(1);

    const claimed = await claimOutreachForSending(db, draft.id);
    expect(claimed.status).toBe("SENDING");
    expect(claimed.sendingStartedAt).not.toBeNull();
    expect(effectiveMessage(claimed)).toBe(emailInput.generatedMessage);

    const sent = await completeOutreachSend(db, draft.id);
    expect(sent.status).toBe("SENT");
    expect(sent.sentAt).not.toBeNull();
    expect(sent.sendingStartedAt).toBeNull();

    const events = await db.select().from(schema.outreachEvents).orderBy(schema.outreachEvents.createdAt);
    const mine = events.filter((e) => e.draftId === draft.id).map((e) => `${e.fromStatus ?? "-"}>${e.toStatus}:${e.actor}`);
    expect(mine).toEqual(["->DRAFT:WORKER", "DRAFT>APPROVED:USER", "APPROVED>SENDING:WORKER", "SENDING>SENT:WORKER"]);
  });

  it("rejects approval of a stale content version", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", emailInput);
    await editOutreachDraft(db, userA, draft.id, { expectedVersion: 1, editedMessage: "Edited text" });
    expect(await codeOf(approveOutreachDraft(db, userA, { draftId: draft.id, expectedVersion: 1 }))).toBe(
      "VERSION_MISMATCH",
    );
    const approved = await approveOutreachDraft(db, userA, { draftId: draft.id, expectedVersion: 2 });
    expect(approved.approvedVersion).toBe(2);
  });

  it("revokes approval when an approved draft is edited", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", emailInput);
    await approveOutreachDraft(db, userA, { draftId: draft.id, expectedVersion: 1 });

    const edited = await editOutreachDraft(db, userA, draft.id, { expectedVersion: 1, recruiterEmail: "other@example.com" });
    expect(edited.status).toBe("DRAFT");
    expect(edited.approvedAt).toBeNull();
    expect(edited.approvedVersion).toBeNull();
    expect(edited.contentVersion).toBe(2);

    expect(await codeOf(claimOutreachForSending(db, draft.id))).toBe("ILLEGAL_TRANSITION");
  });

  it("blocks edits once SENDING or SENT", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", emailInput);
    await approveOutreachDraft(db, userA, { draftId: draft.id, expectedVersion: 1 });
    await claimOutreachForSending(db, draft.id);
    expect(await codeOf(editOutreachDraft(db, userA, draft.id, { expectedVersion: 1, editedMessage: "late edit" }))).toBe(
      "ILLEGAL_TRANSITION",
    );
  });

  it("hides other users' drafts", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", emailInput);
    expect(await codeOf(approveOutreachDraft(db, userB, { draftId: draft.id, expectedVersion: 1 }))).toBe("NOT_FOUND");
    expect(await codeOf(editOutreachDraft(db, userB, draft.id, { expectedVersion: 1, editedMessage: "x" }))).toBe("NOT_FOUND");
    expect(await codeOf(rejectOutreachDraft(db, userB, draft.id))).toBe("NOT_FOUND");
  });

  it("rejects an application id that belongs to someone else", async () => {
    expect(await codeOf(createOutreachDraft(db, userB, "WORKER", { ...emailInput, applicationId: applicationA }))).toBe(
      "NOT_FOUND",
    );
  });

  it("keeps LinkedIn draft-only", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", linkedinInput);
    await approveOutreachDraft(db, userA, { draftId: draft.id, expectedVersion: 1 });
    expect(await codeOf(claimOutreachForSending(db, draft.id))).toBe("ILLEGAL_TRANSITION");
    const sent = await markOutreachSentManually(db, userA, draft.id);
    expect(sent.status).toBe("SENT");
  });

  it("does not let a draft skip approval", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", emailInput);
    expect(await codeOf(claimOutreachForSending(db, draft.id))).toBe("ILLEGAL_TRANSITION");
    expect(await codeOf(markOutreachSentManually(db, userA, draft.id))).toBe("ILLEGAL_TRANSITION");
  });

  it("requires re-approval after a failed send", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", emailInput);
    await approveOutreachDraft(db, userA, { draftId: draft.id, expectedVersion: 1 });
    await claimOutreachForSending(db, draft.id);
    const failed = await failOutreachSend(db, draft.id, "SMTP 550");
    expect(failed.status).toBe("FAILED");
    expect(failed.failureReason).toBe("SMTP 550");

    const reopened = await reopenFailedOutreach(db, userA, draft.id);
    expect(reopened.status).toBe("DRAFT");
    expect(reopened.approvedAt).toBeNull();
    expect(await codeOf(claimOutreachForSending(db, draft.id))).toBe("ILLEGAL_TRANSITION");
  });

  it("makes REJECTED terminal", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", emailInput);
    await rejectOutreachDraft(db, userA, draft.id);
    expect(await codeOf(approveOutreachDraft(db, userA, { draftId: draft.id, expectedVersion: 1 }))).toBe(
      "ILLEGAL_TRANSITION",
    );
  });
});

describe("outreach CHECK constraints", () => {
  it("rejects APPROVED without an approval, or with a mismatched version", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", emailInput);
    await expect(
      db.execute(sql`update outreach_drafts set status = 'APPROVED' where id = ${draft.id}`),
    ).rejects.toThrow();
    await expect(
      db.execute(
        sql`update outreach_drafts set status = 'APPROVED', approved_at = now(), approved_version = 99 where id = ${draft.id}`,
      ),
    ).rejects.toThrow();
  });

  it("rejects a content bump that leaves an approval in place", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", emailInput);
    await approveOutreachDraft(db, userA, { draftId: draft.id, expectedVersion: 1 });
    await expect(
      db.execute(sql`update outreach_drafts set content_version = content_version + 1 where id = ${draft.id}`),
    ).rejects.toThrow();
  });

  it("rejects LinkedIn in SENDING at the database level", async () => {
    const draft = await createOutreachDraft(db, userA, "WORKER", linkedinInput);
    await approveOutreachDraft(db, userA, { draftId: draft.id, expectedVersion: 1 });
    await expect(
      db.execute(sql`update outreach_drafts set status = 'SENDING', sending_started_at = now() where id = ${draft.id}`),
    ).rejects.toThrow();
  });
});
