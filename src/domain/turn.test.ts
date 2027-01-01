import { describe, expect, it } from "vitest";
import { countTurn, isFilledForm, shelfOf, turnBreakdown, turnHeadline, turnText, turnTotal, waitingEnding } from "./turn";

describe("what is waiting for the user", () => {
  it("counts every state but the ones nobody can finish here", () => {
    const t = countTurn(["READY", "READY", "CHECK", "ANSWER", "SIGN_IN", "CANT", null]);
    expect(t).toEqual({ ready: 2, check: 1, answer: 1, signIn: 1 });
    expect(turnTotal(t)).toBe(5);
    expect(turnText(t)).toBe("2 ready, 1 to check, 1 needs an answer, 1 needs a sign-in or check");
    expect(turnHeadline(t)).toBe("5 applications waiting for you");
  });

  it("calls them ready only when every one is", () => {
    expect(turnHeadline(countTurn(["READY", "READY"]))).toBe("2 applications ready to submit");
    expect(turnHeadline(countTurn(["CHECK"]))).toBe("1 application waiting for you");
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

describe("the words the screens count with", () => {
  it("splits the headline's number", () => {
    const t = countTurn(["READY", "CHECK", "CHECK", "ANSWER", "SIGN_IN", "CANT"]);
    expect(turnBreakdown(t)).toBe("1 ready to submit · 2 filled, not checked yet · 1 needs an answer · 1 needs a sign-in or check");
    expect(turnTotal(t)).toBe(5);
  });

  it("shelves closed, archived and dead ends away from the waiting ones, but never one that may have been sent", () => {
    expect(shelfOf({ ending: "ANSWER" })).toBe("waiting");
    expect(shelfOf({ ending: "CANT", postingClosed: true, archived: true })).toBe("closed");
    expect(shelfOf({ ending: "READY", archived: true })).toBe("archived");
    expect(shelfOf({ ending: "CANT" })).toBe("cant");
    expect(shelfOf({ ending: "CANT", postingClosed: true, archived: true, sent: true })).toBe("waiting");
  });

  it("calls a form filled only when it waits for the user with something in it", () => {
    const prepared = { mode: "prepared" as const, ending: "ANSWER" as const, reason: "UNKNOWN_FIELD" as const };
    expect(isFilledForm({ ...prepared, filled: 3 })).toBe(true);
    expect(isFilledForm({ ...prepared, filled: 0 })).toBe(false);
    expect(isFilledForm(prepared)).toBe(true);
    expect(isFilledForm({ ...prepared, reason: "LOGIN_REQUIRED" })).toBe(false);
    expect(isFilledForm({ ...prepared, filled: 3, archived: true })).toBe(false);
    expect(isFilledForm({ ...prepared, filled: 3, postingClosed: true })).toBe(false);
    expect(isFilledForm({ mode: "waiting", ending: "ANSWER", reason: "UNKNOWN_FIELD", filled: 3 })).toBe(false);
    expect(isFilledForm({ mode: "waiting", ending: "CHECK", reason: "FINAL_REVIEW" })).toBe(true);
  });
});
