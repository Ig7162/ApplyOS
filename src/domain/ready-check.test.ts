import { describe, expect, it } from "vitest";
import { mergeBatch } from "./batch-review";
import { endingOf, preparedEnding } from "./ending";
import { blocksThePage, dialogMessage, offersToSendCode, type DialogFacts } from "./ready-check";
import { emptyParkReason, statusLine } from "./stop-reason";

const dialog = (over: Partial<DialogFacts> = {}): DialogFacts => ({ heading: "Verify it's you", text: "We can send a verification code to your email.", buttons: ["Send", "Close dialog"], filled: false, ...over });

describe("dialogs", () => {
  it("tells an offer to send a code from other dialogs", () => {
    expect(offersToSendCode(dialog())).toBe(true);
    expect(offersToSendCode(dialog({ filled: true }))).toBe(true);
    expect(offersToSendCode(dialog({ heading: "Send feedback", text: "Tell us more." }))).toBe(false);
    expect(offersToSendCode(dialog({ buttons: ["Verify", "Resend code"] }))).toBe(false);
  });

  it("treats a dialog that is not the application as in the way, naming it without personal data", () => {
    expect(blocksThePage(dialog())).toBe(true);
    expect(blocksThePage(dialog({ buttons: ["Submit application"] }))).toBe(false);
    expect(blocksThePage(dialog({ filled: true }))).toBe(false);
    expect(blocksThePage(undefined)).toBe(false);
    expect(dialogMessage("Code sent to zelda@example.test")).toContain("Code sent to [email]");
  });
});

describe("a form with nothing filled is never called filled", () => {
  const parked = { reason: "FINAL_REVIEW" as const, needs: [], notes: [] };
  it("in the ending, the list line and the empty reason", () => {
    expect(preparedEnding({ ...parked, filled: 0 })).toMatchObject({ ending: "ANSWER", sentence: "Nothing on the form was filled." });
    expect(preparedEnding({ ...parked, filled: 3, proof: { proven: true } }).ending).toBe("READY");
    expect(endingOf({ status: "AWAITING_HUMAN", reason: "FINAL_REVIEW", filled: 0 })!.sentence).not.toMatch(/form is filled/);
    expect(emptyParkReason({ reason: "FINAL_REVIEW", filled: 0, needs: 0 })).toBe("Nothing was filled");
    const line = statusLine({ status: "FAILED", failureCode: "PREPARED", reason: null, parked: { reason: "FINAL_REVIEW", filled: 0, needs: 0 } });
    expect(line.text).toBe("Nothing was filled");
  });

  it("and is not counted among the filled forms", () => {
    const item = (id: string, filled: number) => ({ id, company: "A", role: "B", preparedAt: new Date(), reason: "FINAL_REVIEW" as const, filled, proof: { proven: true } });
    expect(mergeBatch([], [item("empty", 0), item("full", 2)]).map((e) => e.id)).toEqual(["full"]);
  });
});

describe("a parked row without a run report", () => {
  it("does not claim nothing was filled", () => {
    expect(emptyParkReason({ reason: "FINAL_REVIEW", needs: 0 })).toBeNull();
    expect(emptyParkReason({ reason: "FINAL_REVIEW", filled: 0, needs: 0 })).toBe("Nothing was filled");
    expect(preparedEnding({ reason: "FINAL_REVIEW", needs: [], notes: [], proof: { proven: true } }).ending).toBe("READY");
    expect(preparedEnding({ reason: "FINAL_REVIEW", needs: [], notes: [], filled: 0 }).ending).toBe("ANSWER");
  });
});
