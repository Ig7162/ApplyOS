// src/domain/outreach-status.test.ts
import { describe, expect, it } from "vitest";
import type { OutreachStatus } from "@/db/schema";
import {
  assertOutreachTransition,
  buildOutreachPatch,
  canTransitionOutreach,
  effectiveMessage,
  OutreachTransitionError,
  type OutreachActor,
} from "@/domain/outreach-status";
import {
  approveOutreachDraftSchema,
  createOutreachDraftSchema,
  editOutreachDraftSchema,
} from "@/domain/outreach-schemas";

const ALL: readonly OutreachStatus[] = ["DRAFT", "APPROVED", "SENDING", "SENT", "REJECTED", "FAILED"];
const ACTORS: readonly OutreachActor[] = ["USER", "WORKER", "SYSTEM"];

describe("outreach state machine", () => {
  const allowed: ReadonlyArray<readonly [OutreachStatus, OutreachStatus, OutreachActor]> = [
    ["DRAFT", "APPROVED", "USER"],
    ["DRAFT", "REJECTED", "USER"],
    ["APPROVED", "DRAFT", "USER"],
    ["APPROVED", "REJECTED", "USER"],
    ["APPROVED", "SENDING", "WORKER"],
    ["APPROVED", "SENT", "USER"],
    ["SENDING", "SENT", "WORKER"],
    ["SENDING", "SENT", "SYSTEM"],
    ["SENDING", "FAILED", "WORKER"],
    ["SENDING", "FAILED", "SYSTEM"],
    ["FAILED", "DRAFT", "USER"],
  ];

  it("allows exactly the documented transitions for EMAIL", () => {
    for (const from of ALL) {
      for (const to of ALL) {
        for (const actor of ACTORS) {
          const expected = allowed.some(([f, t, a]) => f === from && t === to && a === actor);
          expect(canTransitionOutreach({ from, to, actor, channel: "EMAIL" }), `${from}->${to} by ${actor}`).toBe(
            expected,
          );
        }
      }
    }
  });

  it("never lets LinkedIn enter SENDING", () => {
    for (const actor of ACTORS) {
      expect(canTransitionOutreach({ from: "APPROVED", to: "SENDING", actor, channel: "LINKEDIN" })).toBe(false);
    }
    expect(canTransitionOutreach({ from: "APPROVED", to: "SENT", actor: "USER", channel: "LINKEDIN" })).toBe(true);
  });

  it("makes SENT and REJECTED terminal", () => {
    for (const from of ["SENT", "REJECTED"] as const) {
      for (const to of ALL) {
        for (const actor of ACTORS) {
          expect(canTransitionOutreach({ from, to, actor, channel: "EMAIL" })).toBe(false);
        }
      }
    }
  });

  it("only a user can approve; a worker cannot", () => {
    expect(canTransitionOutreach({ from: "DRAFT", to: "APPROVED", actor: "WORKER", channel: "EMAIL" })).toBe(false);
    expect(canTransitionOutreach({ from: "DRAFT", to: "APPROVED", actor: "SYSTEM", channel: "EMAIL" })).toBe(false);
  });

  it("throws a typed error for illegal transitions", () => {
    try {
      assertOutreachTransition({ from: "DRAFT", to: "SENT", actor: "USER", channel: "EMAIL" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(OutreachTransitionError);
      expect((error as OutreachTransitionError).code).toBe("ILLEGAL_TRANSITION");
    }
  });
});

describe("buildOutreachPatch", () => {
  const now = new Date("2026-12-20T12:00:00Z");

  it("binds approval to the content version", () => {
    expect(buildOutreachPatch({ to: "APPROVED", now, contentVersion: 3 })).toMatchObject({
      status: "APPROVED",
      approvedAt: now,
      approvedVersion: 3,
    });
  });

  it("clears approval when returning to DRAFT", () => {
    expect(buildOutreachPatch({ to: "DRAFT", now, contentVersion: 3 })).toMatchObject({
      approvedAt: null,
      approvedVersion: null,
      sendingStartedAt: null,
      sentAt: null,
    });
  });

  it("sets and clears the sending claim time", () => {
    expect(buildOutreachPatch({ to: "SENDING", now, contentVersion: 1 }).sendingStartedAt).toEqual(now);
    expect(buildOutreachPatch({ to: "SENT", now, contentVersion: 1 })).toMatchObject({
      sentAt: now,
      sendingStartedAt: null,
    });
  });

  it("requires a failure reason for FAILED", () => {
    expect(() => buildOutreachPatch({ to: "FAILED", now, contentVersion: 1 })).toThrow(OutreachTransitionError);
    expect(() => buildOutreachPatch({ to: "FAILED", now, contentVersion: 1, failureReason: "  " })).toThrow(
      OutreachTransitionError,
    );
    expect(buildOutreachPatch({ to: "FAILED", now, contentVersion: 1, failureReason: "SMTP 550" })).toMatchObject({
      failureReason: "SMTP 550",
      sendingStartedAt: null,
    });
  });
});

describe("effectiveMessage", () => {
  it("prefers the edited message", () => {
    expect(effectiveMessage({ editedMessage: "edited", generatedMessage: "generated" })).toBe("edited");
    expect(effectiveMessage({ editedMessage: null, generatedMessage: "generated" })).toBe("generated");
  });
});

describe("outreach input schemas", () => {
  const base = {
    channel: "EMAIL" as const,
    recruiterName: "Pat Recruiter",
    recruiterEmail: "Pat@Example.com",
    subject: "Interested in the role",
    generatedMessage: "Hi Pat,\n\nI applied for the role.",
  };

  it("accepts a valid email draft and normalizes the address", () => {
    const parsed = createOutreachDraftSchema.parse(base);
    expect(parsed.recruiterEmail).toBe("pat@example.com");
  });

  it("blocks header injection in single-line fields", () => {
    expect(createOutreachDraftSchema.safeParse({ ...base, subject: "Hi\r\nBcc: evil@example.com" }).success).toBe(false);
    expect(createOutreachDraftSchema.safeParse({ ...base, recruiterName: "Pat\nBcc: x@y.z" }).success).toBe(false);
    expect(createOutreachDraftSchema.safeParse({ ...base, subject: "Hi\u2028there" }).success).toBe(false);
  });

  it("allows newlines in the body but not NUL", () => {
    expect(createOutreachDraftSchema.safeParse({ ...base, generatedMessage: "a\nb\r\nc\td" }).success).toBe(true);
    expect(createOutreachDraftSchema.safeParse({ ...base, generatedMessage: "a\u0000b" }).success).toBe(false);
  });

  it("requires a subject and email for EMAIL, a LinkedIn URL for LINKEDIN", () => {
    expect(createOutreachDraftSchema.safeParse({ ...base, subject: undefined }).success).toBe(false);
    expect(createOutreachDraftSchema.safeParse({ ...base, recruiterEmail: undefined }).success).toBe(false);
    expect(
      createOutreachDraftSchema.safeParse({
        channel: "LINKEDIN",
        recruiterName: "Pat",
        generatedMessage: "Hello",
      }).success,
    ).toBe(false);
  });

  it("only accepts https linkedin.com profile URLs", () => {
    const li = { channel: "LINKEDIN" as const, recruiterName: "Pat", generatedMessage: "Hello" };
    expect(
      createOutreachDraftSchema.safeParse({ ...li, recruiterLinkedinUrl: "https://www.linkedin.com/in/pat" }).success,
    ).toBe(true);
    expect(
      createOutreachDraftSchema.safeParse({ ...li, recruiterLinkedinUrl: "http://www.linkedin.com/in/pat" }).success,
    ).toBe(false);
    expect(
      createOutreachDraftSchema.safeParse({ ...li, recruiterLinkedinUrl: "https://linkedin.com.evil.test/in/pat" })
        .success,
    ).toBe(false);
  });

  it("edit needs a version and at least one change", () => {
    expect(editOutreachDraftSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(editOutreachDraftSchema.safeParse({ editedMessage: "x" }).success).toBe(false);
    expect(editOutreachDraftSchema.safeParse({ expectedVersion: 1, editedMessage: "x" }).success).toBe(true);
    expect(editOutreachDraftSchema.safeParse({ expectedVersion: 1, editedMessage: null }).success).toBe(true);
  });

  it("approve needs a uuid and a version", () => {
    expect(approveOutreachDraftSchema.safeParse({ draftId: "nope", expectedVersion: 1 }).success).toBe(false);
    expect(
      approveOutreachDraftSchema.safeParse({ draftId: "3b241101-e2bb-4255-8caf-4136c566a962", expectedVersion: 1 })
        .success,
    ).toBe(true);
  });
});
