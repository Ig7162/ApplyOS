import { describe, expect, it } from "vitest";
import { commonAnswersSchema } from "@/db/types";
import { aiBlockReason } from "./ai-answer";
import type { CandidateAnswers } from "./candidate-answers";
import { mapField, mapGraduationConfirmation, type FieldDescriptor } from "./form-field-mapping";

const base: CandidateAnswers = { fullName: "Zelda Quimby", email: "z@example.test" };
const yn = (label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({
  key: "k", label, kind: "radio", required: true, options: ["Yes", "No"], ...extra,
});
const value = (v: string) => ({ kind: "VALUE", value: v });
const human = { kind: "NEEDS_HUMAN" };

const HYBRID = [
  "Are you able to work from our US office three days per week?",
  "We work from our offices on Mondays, Tuesdays, and Thursdays (Anchor Days). If you need an accommodation, let us know. Are you able and willing to do this?*",
  "Are you open to hybrid/in-office work?",
  "Are you able to commute to the office?",
];
const FULL = ["Are you able to work fully onsite?", "Are you willing to work in our office 5 days a week?"];

describe("office attendance", () => {
  it.each(HYBRID)("answers %s", (label) => {
    expect(mapField(yn(label), { ...base, inOfficeOk: "hybrid_ok" })).toEqual(value("Yes"));
    expect(mapField(yn(label), { ...base, inOfficeOk: "onsite_ok" })).toEqual(value("Yes"));
    expect(mapField(yn(label), { ...base, inOfficeOk: "remote_only" })).toEqual(value("No"));
    expect(mapField(yn(label), base)).toMatchObject(human);
  });

  it.each(FULL)("needs onsite_ok for %s", (label) => {
    expect(mapField(yn(label), { ...base, inOfficeOk: "onsite_ok" })).toEqual(value("Yes"));
    expect(mapField(yn(label), { ...base, inOfficeOk: "hybrid_ok" })).toMatchObject(human);
    expect(mapField(yn(label), { ...base, inOfficeOk: "remote_only" })).toEqual(value("No"));
  });

  it("leaves relocation to its own rule", () => {
    const label = "Are you willing to relocate to work in our office?";
    expect(mapField(yn(label), { ...base, inOfficeOk: "onsite_ok" })).toMatchObject(human);
    expect(mapField(yn(label), { ...base, inOfficeOk: "remote_only", willingToRelocate: true })).toEqual(value("Yes"));
  });

  it("ignores other office questions", () => {
    for (const label of ["Are you comfortable with Microsoft Office?", "Which office are you able to work from?"]) {
      expect(mapField(yn(label), { ...base, inOfficeOk: "onsite_ok" })).toMatchObject(human);
    }
  });

  it("is never put to the model", () => {
    const facts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
    for (const label of HYBRID) expect(aiBlockReason({ label, kind: "yesno", options: ["Yes", "No"] }, facts)).not.toBeNull();
  });

  it("defaults to not set", () => {
    expect(commonAnswersSchema.parse({}).inOfficeOk).toBeNull();
  });
});

describe("graduation date confirmation", () => {
  const LABEL = "I confirm that my graduation date will be either Fall 2026 or Spring 2027*";
  const at = (educationEnd: string | undefined): CandidateAnswers => ({ ...base, educationEnd });

  it("picks by the option text", () => {
    expect(mapField(yn(LABEL), at("2026-12"))).toEqual(value("Yes"));
    expect(mapField(yn(LABEL, { options: ["I confirm", "I do not confirm"] }), at("2026-12"))).toEqual(value("I confirm"));
    expect(mapField(yn(LABEL, { kind: "select", options: ["Yes, I confirm", "No"] }), at("2026-12"))).toEqual(value("Yes, I confirm"));
    expect(mapField(yn(LABEL, { kind: "combobox", options: undefined }), at("2026-12"))).toMatchObject(value("Yes"));
  });

  it("ticks a lone box or a one-box group", () => {
    expect(mapField(yn(LABEL, { kind: "checkbox", options: undefined }), at("2026-12"))).toEqual({ kind: "VALUE", value: true });
    expect(mapGraduationConfirmation({ label: LABEL, kind: "checkboxes", required: true, options: ["I confirm"] }, "2026-12")).toEqual({ kind: "VALUE", value: ["I confirm"] });
  });

  it("says no when the term is not listed", () => {
    expect(mapField(yn(LABEL), at("2027-12"))).toEqual(value("No"));
    expect(mapField(yn(LABEL), at("2026-05"))).toEqual(value("No"));
    expect(mapField(yn(LABEL, { kind: "checkbox", options: undefined }), at("2027-12"))).toMatchObject(human);
  });

  it("hands over what it cannot tell", () => {
    expect(mapField(yn(LABEL), at(undefined))).toMatchObject(human);
    for (const label of [
      "Please confirm you will graduate between Fall 2025 and Fall 2027",
      "I confirm I will graduate by Spring 2027",
      "I confirm my graduation date is Fall 2026 and I agree to a background check",
    ]) {
      expect(mapField(yn(label), at("2026-12"))).toMatchObject(human);
    }
  });
});
