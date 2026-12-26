import { describe, expect, it } from "vitest";
import { approveEffect, readGeneration, stageValue, stateLine, TAILOR_STAGES, TAILOR_STALE_MS, tailorFailureMessage, tailorPhase } from "./tailored-card-state";

const now = 1_800_000_000_000;

describe("tailoring stage mapping", () => {
  it("reads each stage with the time it was asked for", () => {
    for (const stage of TAILOR_STAGES) expect(readGeneration(stageValue(stage, now - 5000), now, now)).toEqual({ kind: "working", stage, startedMs: now - 5000 });
  });
  it("is idle when nothing is pending, including a run's own note", () => {
    expect(readGeneration(null, now, now)).toEqual({ kind: "idle" });
    expect(readGeneration("AUTO_TIMEOUT", now, now)).toEqual({ kind: "idle" });
  });
  it("reports failures, and a stage that stopped moving, instead of looking stuck", () => {
    expect(readGeneration("NO_POSTING", now, now)).toEqual({ kind: "failed", code: "NO_POSTING" });
    expect(readGeneration(stageValue("WRITING", 0), now - TAILOR_STALE_MS - 1, now)).toEqual({ kind: "failed", code: "STALLED" });
  });
  it("has a plain message for every failure", () => {
    expect(tailorFailureMessage("AI_RATE_LIMITED")).toMatch(/free AI limit/);
    expect(tailorFailureMessage("AI_HTTP_ERROR")).toMatch(/could not be reached/);
    expect(tailorFailureMessage("FAILED")).toBe("Writing the resume failed.");
  });
});

describe("card phase", () => {
  const idle = { kind: "idle" } as const;
  const base = { generation: idle, draft: null, card: "none", resumeUsed: null } as const;
  it("moves from not started to ready to approved", () => {
    expect(tailorPhase(base)).toBe("not_started");
    expect(tailorPhase({ ...base, generation: { kind: "working", stage: "QUEUED", startedMs: null } })).toBe("writing");
    expect(tailorPhase({ ...base, generation: { kind: "failed", code: "TIMEOUT" } })).toBe("failed");
    expect(tailorPhase({ ...base, draft: "DRAFT" })).toBe("ready");
    expect(tailorPhase({ ...base, draft: "APPROVED" })).toBe("approved");
    expect(tailorPhase({ ...base, draft: "REJECTED" })).toBe("original");
    expect(tailorPhase({ ...base, draft: "APPROVED", card: "swap", resumeUsed: "SWAPPED" })).toBe("swapped");
    expect(tailorPhase({ ...base, draft: "APPROVED", card: "swap", resumeUsed: "ORIGINAL" })).toBe("approved");
    expect(tailorPhase({ ...base, draft: "DRAFT", card: "submitted" })).toBe("submitted");
  });
  it("keeps the old draft in view when writing a new one fails", () => {
    expect(tailorPhase({ ...base, draft: "DRAFT", generation: { kind: "failed", code: "TIMEOUT" } })).toBe("ready");
  });
  it("says what approving will do", () => {
    expect(approveEffect("swap", "AWAITING_HUMAN")).toContain("swaps");
    expect(approveEffect("reopen", "FAILED")).toContain("reopen");
    expect(approveEffect("none", "QUEUED")).toContain("next run");
  });
});

describe("state line", () => {
  const base = { phase: "ready", card: { kind: "reopen", message: null }, status: "FAILED", resumeUsed: "ORIGINAL", autoUsed: false, fallback: null } as const;
  it("says one thing about what is uploaded", () => {
    expect(stateLine(base)).toBe("Not approved yet: your original resume is used until you approve this.");
    expect(stateLine({ ...base, phase: "approved" })).toBe("Approved. It is used when you reopen.");
    expect(stateLine({ ...base, phase: "approved", resumeUsed: "SWAPPING" })).toContain("Couldn't swap");
    expect(stateLine({ ...base, status: "AWAITING_HUMAN", resumeUsed: "TAILORED" })).toContain("version you approved earlier");
  });
});
