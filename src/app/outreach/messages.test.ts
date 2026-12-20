import { describe, expect, it } from "vitest";
import { z } from "zod";
import { OutreachTransitionError } from "@/domain/outreach-status";
import { GenerationError } from "@/domain/outreach-generation";
import { generationErrorState, outreachErrorState, postingStatusMessage } from "./messages";

describe("outreachErrorState", () => {
  it("maps each transition error code to a user message", () => {
    for (const code of ["NOT_FOUND", "ILLEGAL_TRANSITION", "VERSION_MISMATCH", "INVALID_CONTENT"] as const) {
      const state = outreachErrorState(new OutreachTransitionError(code, "EMAIL drafts need a subject"));
      expect(state?.error, code).toBeTruthy();
    }
  });

  it("does not leak internal transition details for illegal transitions", () => {
    const state = outreachErrorState(new OutreachTransitionError("ILLEGAL_TRANSITION", "SENT -> DRAFT is not allowed for USER on EMAIL"));
    expect(state?.error).not.toMatch(/SENT|USER|EMAIL/);
  });

  it("returns field errors for zod failures", () => {
    const result = z.object({ subject: z.string().min(1) }).safeParse({ subject: "" });
    if (result.success) throw new Error("expected failure");
    expect(outreachErrorState(result.error)?.fieldErrors?.subject?.length).toBeGreaterThan(0);
  });

  it("returns null for unexpected errors so callers rethrow", () => {
    expect(outreachErrorState(new Error("db down"))).toBeNull();
  });
});

describe("generationErrorState", () => {
  it("maps every generation error code to a message that does not echo details", () => {
    for (const code of ["NOT_CONFIGURED", "RATE_LIMITED", "NOT_FOUND", "INCOMPLETE_PROFILE", "MODEL_FAILED", "INVALID_OUTPUT"] as const) {
      const state = generationErrorState(new GenerationError(code, "secret detail sk-ant-123"));
      expect(state?.error, code).toBeTruthy();
      expect(state?.error).not.toContain("sk-ant");
    }
  });

  it("returns null for other errors so callers rethrow", () => {
    expect(generationErrorState(new Error("x"))).toBeNull();
  });
});

describe("postingStatusMessage", () => {
  it("has a message for every posting status", () => {
    for (const status of ["PASTED", "FETCHED", "UNAVAILABLE", "SKIPPED_BLOCKED_SITE", "NOT_REQUESTED"] as const) {
      expect(postingStatusMessage(status).length, status).toBeGreaterThan(10);
    }
    expect(postingStatusMessage("UNAVAILABLE")).toMatch(/Paste/);
  });
});
