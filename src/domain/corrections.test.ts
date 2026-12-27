import { describe, expect, it } from "vitest";
import { applyCorrection, correctionForRun, correctionKey, correctionLabel, correctionValues, isCorrectable, mayHoldAnswer, optionsHash, type Correction } from "./corrections";

const c = (label: string, over: Partial<Correction> = {}): Correction => ({
  id: "1", labelKey: correctionKey(label), kind: "text", effect: "ANSWER", values: ["Blue"], optionsHash: null, ...over,
});
const q = (label: string, kind = "text", options?: string[]) => ({ label, kind, ...(options ? { options } : {}) });

describe("what a correction may hold", () => {
  it.each([
    q("Gender", "select", ["Male", "Female"]),
    q("Are you a protected veteran?", "radio", ["Yes", "No"]),
    q("Do you hold an active security clearance?", "radio", ["Yes", "No"]),
    q("Street address"),
    q("I certify that the information is accurate", "radio", ["Yes", "No"]),
    q("Signature"),
    q("Password"),
    q("Company (Work Experience 2)"),
    { ...q("Anything"), source: "eeo" },
  ])("keeps no answer for $label", (question) => {
    expect(mayHoldAnswer(question)).toBe(false);
    expect(correctionValues(question, ["x"])).toBeNull();
  });

  it("keeps an ordinary one", () => expect(correctionValues(q("Favourite colour"), ["Blue"])).toEqual(["Blue"]));

  it("takes links and emails out of the stored wording", () => {
    expect(correctionLabel("Favourite colour? Write to jo@example.test")).not.toContain("jo@example.test");
  });

  it("is not offered for files, passwords or cover letters", () => {
    expect(isCorrectable({ label: "Resume", kind: "file" })).toBe(false);
    expect(isCorrectable({ label: "Cover letter", kind: "textarea" })).toBe(false);
    expect(isCorrectable({ label: "City", kind: "text" })).toBe(true);
  });
});

describe("applyCorrection", () => {
  it("speaks only for its own wording", () => {
    expect(applyCorrection(q("Favourite colour *"), [c("Favourite colour")])).toMatchObject({ do: "answer", hit: { value: "Blue", id: "correction:1" } });
    expect(applyCorrection(q("Favourite colour of your car"), [c("Favourite colour")])).toBeNull();
  });

  it("asks the user when the form cannot take the corrected answer", () => {
    expect(applyCorrection(q("Team", "select", ["Red", "Green"]), [c("Team", { kind: "select" })])).toEqual({ do: "ask" });
  });

  it("ties a wrong pick to its list", () => {
    const list = [c("Team", { kind: "select", optionsHash: optionsHash(["Blue", "Red"]) })];
    expect(applyCorrection(q("Team", "select", ["Red", "Blue"]), list)).toMatchObject({ do: "answer" });
    expect(applyCorrection(q("Team", "select", ["Navy", "Blue"]), list)).toBeNull();
  });

  it("never types a stored answer into a question that may hold none", () => {
    expect(applyCorrection(q("Gender", "text"), [c("Gender")])).toEqual({ do: "ask" });
  });
});

describe("correctionForRun", () => {
  const kept = [{ labelKey: correctionKey("Favourite colour"), kind: "text" as const, values: ["Red"], origin: "you" as const }];
  it("lets the user's own answer for this application stand against 'ask me' only", () => {
    expect(correctionForRun(q("Favourite colour"), [c("Favourite colour", { effect: "ASK", values: [] })], kept))
      .toMatchObject({ replayed: true, verdict: { do: "answer", hit: { value: "Red" } } });
    expect(correctionForRun(q("Favourite colour"), [c("Favourite colour")], kept)).toMatchObject({ replayed: false, verdict: { hit: { value: "Blue" } } });
    expect(correctionForRun(q("Favourite colour"), [c("Favourite colour", { effect: "BLANK", values: [] })], kept)).toEqual({ replayed: false, verdict: { do: "blank" } });
  });
});
