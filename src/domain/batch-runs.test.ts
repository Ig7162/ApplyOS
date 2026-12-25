import { describe, expect, it } from "vitest";
import {
  BATCH_BONUS_MAX_MS, batchBonusMs, canaryDecision, canaryResultAtEnd, canaryResultAtHandoff, HOLD_MS, hostFamily, orderBySimilarity,
  type CanaryRow,
} from "./batch-runs";

const now = new Date("2026-01-01T00:00:00Z");
const row = (over: Partial<CanaryRow>): CanaryRow => ({ state: "TESTING", applicationId: "a", heldUntil: null, updatedAt: now, ...over });
const decide = (r: CanaryRow | null, over: Partial<Parameters<typeof canaryDecision>[0]> = {}) =>
  canaryDecision({ row: r, applicationId: "b", testRunning: true, groupSize: 3, now, ...over });

describe("test run of a group", () => {
  it("tests a group of three, not two", () => {
    expect(decide(null)).toBe("test");
    expect(decide(null, { groupSize: 2 })).toBe("go");
  });

  it("waits for the test, holds after a bad one, and lets go after six hours", () => {
    expect(decide(row({}))).toBe("wait");
    expect(decide(row({}), { testRunning: false })).toBe("test");
    const held = row({ state: "HELD", heldUntil: new Date(now.getTime() + HOLD_MS) });
    expect(decide(held)).toBe("held");
    expect(decide(held, { now: new Date(now.getTime() + HOLD_MS + 1) })).toBe("go");
    expect(decide(row({ state: "PASSED" }))).toBe("go");
    // "Run one more test", with only two left.
    expect(decide(row({ applicationId: null }), { groupSize: 2 })).toBe("test");
  });

  it("counts only filler trouble as a failure", () => {
    for (const code of ["NO_FORM", "STUCK_FIRST_PAGE", "SITE_BLOCKED"]) expect(canaryResultAtHandoff({ code, failedFields: 0 })).toBe("failed");
    expect(canaryResultAtHandoff({ failedFields: 3 })).toBe("failed");
    expect(canaryResultAtHandoff({ failedFields: 1 })).toBe("passed");
    expect(canaryResultAtEnd({ submitted: false, code: "NETWORK_ERROR", reason: "net" })).toBe("unknown");
    expect(canaryResultAtEnd({ submitted: false, code: "AUTOMATION_ERROR", reason: "Greenhouse application form not found on the page" })).toBe("failed");
    expect(canaryResultAtEnd({ submitted: true })).toBe("passed");
  });
});

describe("batch order", () => {
  it("never moves a job ahead by more than one step or past the fast lane", () => {
    expect(batchBonusMs({ sameFamily: true, overlap: 1 })).toBe(BATCH_BONUS_MAX_MS);
    expect(batchBonusMs({ sameFamily: false, overlap: 1 })).toBe(0);
    const item = (id: string, family: string, priority: number) => ({ id, family, priority, questions: new Set<string>() });
    const order = orderBySimilarity([item("a", "lever", 3), item("b", "ashby", 3), item("c", "lever", 4), item("d", "lever", 9), item("f", "ashby", 1)]);
    expect(order.map((o) => o.id)).toEqual(["f", "b", "a", "c", "d"]);
    expect(hostFamily("https://www.careers.example.com/x")).toBe("careers.example.com");
  });
});
