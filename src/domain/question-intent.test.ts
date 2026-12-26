import { describe, expect, it } from "vitest";
import type { CandidateAnswers } from "./candidate-answers";
import { buildCandidateAnswers } from "./candidate-answers";
import { mapField, mapGraduationConfirmation } from "./form-field-mapping";
import { canonicalLabel, isClassifiable, parseIntentReply, QUESTION_INTENTS, type IntentField, type QuestionIntent } from "./question-intent";

const ctx = { company: "Globex", employers: ["Initech"] };
const field = (label: string, over: Partial<IntentField> = {}): IntentField => ({ key: "k", label, kind: "radio", required: true, options: ["Yes", "No"], ...over });
const label = (intent: QuestionIntent, text: string, kind = "radio") => canonicalLabel(intent, { label: text, kind }, ctx);

const answers: CandidateAnswers = {
  ...buildCandidateAnswers(
    { schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "z@example.test", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
    {},
  ),
  willingToRelocate: true,
  authorizedToWorkInUS: true,
  requiresSponsorship: false,
  requiresSponsorshipFuture: false,
  is18OrOlder: true,
  inOfficeOk: "hybrid_ok",
  referralSource: "LinkedIn",
};
const map = (canonical: string) => mapField({ key: "k", label: canonical, kind: "radio", required: true, options: ["Yes", "No"] }, answers);

describe("what may be classified", () => {
  it("takes unfamiliar required questions only", () => {
    expect(isClassifiable(field("Would a move to our Austin hub work for you?"))).toBe(true);
    expect(isClassifiable(field("Would a move to our Austin hub work for you?", { required: false }))).toBe(false);
    expect(isClassifiable(field("Would a move to our Austin hub work for you?", { entry: true }))).toBe(false);
    // The rules already speak about it, even to leave it to the user.
    expect(isClassifiable(field("Are you able to work without sponsorship?"))).toBe(false);
  });

  it.each([
    "What is your gender?",
    "Please share your date of birth",
    "Which religion do you practice?",
    "Enter the verification code we sent",
    "Create a password",
    "Social security number",
    "I agree to the arbitration terms",
    "What security clearance do you hold?",
    "Desired salary",
    "If yes, which one?",
    "Is z@example.test still right?",
    "Rank your first office preference",
  ])("never sends %s", (text) => {
    expect(isClassifiable(field(text))).toBe(false);
  });
});

describe("canonical labels", () => {
  it("reach a rule that uses the saved answer", () => {
    const cases: Array<[QuestionIntent, string, string]> = [
      ["RELOCATION", "Would a move to Austin work for you?", "Yes"],
      ["WORK_AUTH", "Do you have the legal right and are you eligible for employment here?", "Yes"],
      ["SPONSORSHIP_NOW", "Is immigration sponsorship something you seek?", "No"],
      ["AGE_18", "Have you turned 18?", "Yes"],
      ["OFFICE_ATTENDANCE", "Does three days in the office suit you?", "Yes"],
    ];
    for (const [intent, text, expected] of cases) {
      const canonical = label(intent, text);
      expect(canonical, intent).not.toBeNull();
      expect(map(canonical!), intent).toEqual({ kind: "VALUE", value: expected });
    }
  });

  it("keeps a five-day office wording away from a hybrid-only answer", () => {
    const canonical = label("OFFICE_ATTENDANCE", "Does being on site every day suit you?")!;
    expect(map(canonical).kind).toBe("NEEDS_HUMAN");
  });

  it("keeps the graduation rule's own reading of the terms", () => {
    const canonical = label("GRADUATION_TERM", "Graduating Fall 2026?")!;
    expect(mapGraduationConfirmation({ label: canonical, kind: "radio", required: true, options: ["Yes", "No"] }, "2026-12")).toEqual({ kind: "VALUE", value: "Yes" });
  });

  it.each<[QuestionIntent, string]>([
    ["SPONSORSHIP_NOW", "Can you work here without a visa?"],
    ["WORK_AUTH", "Are you not yet eligible for employment?"],
    ["WORK_AUTH", "Are you legally permitted to take a job in Canada?"],
    ["WORK_AUTH", "Would you need a work permit?"],
    ["RELOCATION", "Do you currently live near Austin or would you have to move?"],
    ["AGE_18", "Are you over 21?"],
    ["GPA", "Was your high school grade average high?"],
    ["RELOCATION", "Are you friendly?"],
    ["LINK_GITHUB", "Do you use GitHub?"],
    ["CURRENT_EMPLOYEE", "Are you presently on Hooli's payroll, employed there?"],
  ])("refuses %s for %s", (intent, text) => {
    expect(label(intent, text)).toBeNull();
  });

  it("asks about the current employer only for this company and never one the user works at", () => {
    expect(label("CURRENT_EMPLOYEE", "Is Globex your present employer?")).toBe("Are you currently employed by Globex?");
    expect(canonicalLabel("CURRENT_EMPLOYEE", { label: "Is Globex (part of Initech) your present employer?", kind: "radio" }, ctx)).toBeNull();
  });

  it("has a guard for every intent", () => {
    for (const intent of QUESTION_INTENTS) expect(() => label(intent, "anything at all")).not.toThrow();
  });
});

describe("reply", () => {
  it("turns low confidence and unknown intents into NONE and drops unasked ids", () => {
    const raw = JSON.stringify({
      answers: [
        { id: "i1", intent: "RELOCATION", confidence: "high" },
        { id: "i2", intent: "RELOCATION", confidence: "low" },
        { id: "i3", intent: "SALARY", confidence: "high" },
        { id: "i9", intent: "RELOCATION", confidence: "high" },
      ],
    });
    expect([...parseIntentReply(raw, new Set(["i1", "i2", "i3"]))!]).toEqual([["i1", "RELOCATION"], ["i2", "NONE"], ["i3", "NONE"]]);
    expect(parseIntentReply("nope", new Set())).toBeNull();
  });
});
