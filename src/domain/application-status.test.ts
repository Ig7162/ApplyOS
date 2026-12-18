import { describe, expect, it } from "vitest";
import { ALLOWED_TRANSITIONS, assertTransition, canTransition, isLive } from "./application-status";

describe("application status state machine", () => {
  it("allows exactly the documented transitions", () => {
    expect(ALLOWED_TRANSITIONS).toEqual({
      QUEUED: ["RUNNING", "FAILED"],
      RUNNING: ["AWAITING_HUMAN", "SUBMITTED", "FAILED"],
      AWAITING_HUMAN: ["RUNNING", "SUBMITTED", "FAILED"],
      FAILED: ["QUEUED"],
      SUBMITTED: [],
    });
  });
  it("SUBMITTED is terminal", () => {
    for (const s of ["QUEUED", "RUNNING", "AWAITING_HUMAN", "FAILED", "SUBMITTED"] as const) {
      expect(canTransition("SUBMITTED", s)).toBe(false);
    }
  });
  it("assertTransition throws on illegal edges", () => {
    expect(() => assertTransition("QUEUED", "SUBMITTED")).toThrow(/Illegal/);
    expect(() => assertTransition("QUEUED", "RUNNING")).not.toThrow();
  });
  it("isLive only for RUNNING and AWAITING_HUMAN", () => {
    expect(["QUEUED", "RUNNING", "AWAITING_HUMAN", "SUBMITTED", "FAILED"].filter((s) => isLive(s as never))).toEqual([
      "RUNNING",
      "AWAITING_HUMAN",
    ]);
  });
});
