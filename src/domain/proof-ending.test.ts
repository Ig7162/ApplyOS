import { describe, expect, it } from "vitest";
import { endingOf, preparedEnding } from "./ending";
import { stopReason } from "./stop-reason";

const parked = { reason: "FINAL_REVIEW" as const, needs: [], notes: [] };

describe("Ready needs a proof", () => {
  it("a parked row from before the check reads as not checked", () => {
    const view = preparedEnding(parked);
    expect(view.ending).toBe("CHECK");
    expect(view.action).toBe("Open & check");
    expect(view.sentence).not.toMatch(/ready/i);
  });

  it("is Ready only with everything proven", () => {
    expect(preparedEnding({ ...parked, proof: { proven: false } }).ending).toBe("CHECK");
    expect(preparedEnding({ ...parked, proof: { proven: true } }).ending).toBe("READY");
  });

  it("words a waiting final review the same way", () => {
    expect(stopReason({ reason: "FINAL_REVIEW" })).toBe("Filled, not checked yet");
    expect(stopReason({ reason: "FINAL_REVIEW", proven: true })).toBe("Ready to submit");
    expect(endingOf({ status: "AWAITING_HUMAN", reason: "FINAL_REVIEW" })?.ending).toBe("CHECK");
  });
});
