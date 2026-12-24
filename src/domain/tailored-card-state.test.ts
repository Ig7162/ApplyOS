import { describe, expect, it } from "vitest";
import { tailoredCardState, type CardInput } from "./tailored-card-state";

const state = (patch: Partial<CardInput>) =>
  tailoredCardState({ status: "FAILED", failureCode: null, resumeUsed: "ORIGINAL", hasResume: true, submitAttempted: false, ...patch });

describe("tailored resume card", () => {
  it("offers a swap while the run waits", () => {
    expect(state({ status: "AWAITING_HUMAN" })).toMatchObject({ kind: "swap", message: expect.stringContaining("Approve to swap it onto the open form") });
    expect(state({ status: "AWAITING_HUMAN", resumeUsed: "SWAPPED" })).toEqual({ kind: "swap", message: null });
  });
  it("reopens a prepared application", () => {
    expect(state({ failureCode: "PREPARED" }).kind).toBe("reopen");
  });
  it("offers nothing once submitted", () => {
    expect(state({ status: "SUBMITTED" })).toEqual({ kind: "submitted", message: "Already submitted with your original resume." });
    expect(state({ status: "SUBMITTED", resumeUsed: "TAILORED" })).toMatchObject({ message: "Submitted with your tailored resume." });
  });
  it("retries other failures, asking first when it may have gone through", () => {
    expect(state({ failureCode: "NETWORK_ERROR" })).toMatchObject({ kind: "retry", mustConfirm: false });
    expect(state({ failureCode: "SUBMIT_UNKNOWN" })).toMatchObject({ kind: "retry", mustConfirm: true });
    expect(state({ failureCode: "PREPARED", submitAttempted: true })).toMatchObject({ kind: "retry", mustConfirm: true });
  });
  it("has no action while queued or running", () => {
    expect(state({ status: "QUEUED" }).kind).toBe("none");
    expect(state({ status: "RUNNING" }).kind).toBe("none");
  });
});
