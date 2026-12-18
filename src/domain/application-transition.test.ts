import { describe, expect, it } from "vitest";
import { buildTransitionPatch } from "./application-transition";

const now = new Date("2026-01-01T00:00:00Z");

describe("buildTransitionPatch", () => {
  it("rejects illegal edges", () => {
    expect(() => buildTransitionPatch("QUEUED", "SUBMITTED")).toThrow(/Illegal/);
  });
  it("QUEUED -> RUNNING marks startedAt-if-null and clears human fields", () => {
    const p = buildTransitionPatch("QUEUED", "RUNNING", { now });
    expect(p.startedAtIfNull).toBe(true);
    expect(p.set).toMatchObject({ status: "RUNNING", humanActionReason: null, awaitingHumanSince: null });
  });
  it("AWAITING_HUMAN requires a reason", () => {
    expect(() => buildTransitionPatch("RUNNING", "AWAITING_HUMAN")).toThrow(/reason/);
    const p = buildTransitionPatch("RUNNING", "AWAITING_HUMAN", { reason: "CAPTCHA", now });
    expect(p.set).toMatchObject({ humanActionReason: "CAPTCHA", awaitingHumanSince: now });
    expect(p.set).not.toHaveProperty("containerId"); // still live
  });
  it("FAILED requires code and reason, stamps failedAt, clears runner state", () => {
    expect(() => buildTransitionPatch("RUNNING", "FAILED", { failureCode: "RUN_TIMEOUT" })).toThrow(/failureReason/);
    const p = buildTransitionPatch("AWAITING_HUMAN", "FAILED", {
      failureCode: "HUMAN_TIMEOUT",
      failureReason: "timed out",
      now,
    });
    expect(p.set).toMatchObject({
      failureCode: "HUMAN_TIMEOUT",
      failedAt: now,
      containerId: null,
      runnerHost: null,
      vncWsPort: null,
      vncTokenHash: null,
      vncTokenScope: null,
      vncTokenExpiresAt: null,
    });
  });
  it("SUBMITTED stamps submittedAt and clears runner state", () => {
    const p = buildTransitionPatch("RUNNING", "SUBMITTED", { now });
    expect(p.set).toMatchObject({ submittedAt: now, containerId: null, vncTokenHash: null });
  });
  it("QUEUED (retry) increments attempt and clears failure fields", () => {
    const p = buildTransitionPatch("FAILED", "QUEUED", { now });
    expect(p.incrementAttempt).toBe(true);
    expect(p.set).toMatchObject({ failureCode: null, failureReason: null, failedAt: null, queuedAt: now });
  });
  it("cancel before start (QUEUED -> FAILED) does not touch runner fields", () => {
    const p = buildTransitionPatch("QUEUED", "FAILED", { failureCode: "CANCELLED", failureReason: "user", now });
    expect(p.set).not.toHaveProperty("containerId");
  });
});
