import { describe, expect, it } from "vitest";
import { countTurn, turnHeadline, turnText, turnTotal, waitingEnding } from "./turn";

describe("what is waiting for the user", () => {
  it("counts every state but the ones nobody can finish here", () => {
    const t = countTurn(["READY", "READY", "CHECK", "ANSWER", "SIGN_IN", "CANT", null]);
    expect(t).toEqual({ ready: 2, check: 1, answer: 1, signIn: 1 });
    expect(turnTotal(t)).toBe(5);
    expect(turnText(t)).toBe("2 ready, 1 to check, 1 needs an answer, 1 needs a sign-in or check");
    expect(turnHeadline(t)).toBe("5 waiting for you");
  });

  it("calls them ready only when every one is", () => {
    expect(turnHeadline(countTurn(["READY", "READY"]))).toBe("2 ready for you");
    expect(turnHeadline(countTurn(["CHECK"]))).toBe("1 waiting for you");
    expect(turnHeadline(countTurn([]))).toBe("Nothing is waiting");
    expect(turnText(countTurn([]))).toBe("");
  });

  it("an open form is ready only with a full check", () => {
    const counts = { needsYou: 0, filled: 12, ai: 2 };
    expect(waitingEnding({ reason: "FINAL_REVIEW", counts, proof: { proven: true } })).toBe("READY");
    expect(waitingEnding({ reason: "FINAL_REVIEW", counts, proof: null })).toBe("CHECK");
    expect(waitingEnding({ reason: "FINAL_REVIEW", counts, proof: { proven: false, result: { problems: ["NOT_APPLICATION"] } } })).toBe("SIGN_IN");
    expect(waitingEnding({ reason: "UNKNOWN_FIELD", counts: { ...counts, needsYou: 2 } })).toBe("ANSWER");
    expect(waitingEnding({ reason: "CAPTCHA", counts: null })).toBe("SIGN_IN");
  });
});
