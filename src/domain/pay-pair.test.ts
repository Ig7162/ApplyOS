import { describe, expect, it } from "vitest";
import { applicationPreferencesSchema, resumeDataSchema } from "@/db/types";
import { aiBlockReason } from "./ai-answer";
import { buildCandidateAnswers } from "./candidate-answers";
import { mapField, type FieldDescriptor } from "./form-field-mapping";
import { isMeaninglessLabel } from "./label-safety";
import { pickSavedAnswer } from "./saved-answers";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [],
  education: [],
});
const answers = (min: number) => buildCandidateAnswers(resume, applicationPreferencesSchema.parse({ salaryExpectation: { min, currency: "USD" } }));
const text = (label: string, required: boolean): FieldDescriptor => ({ label, kind: "text", required, key: label });

describe("a pay range drawn as two boxes", () => {
  it("takes the saved figure as the minimum, and as the maximum only when required", () => {
    expect(mapField(text("Salary Range (minimum)", true), answers(80_000))).toMatchObject({ kind: "VALUE", value: "80000" });
    expect(mapField(text("Salary Range (maximum)", true), answers(80_000))).toMatchObject({ kind: "VALUE", value: "80000" });
    expect(mapField(text("Salary Range (maximum)", false), answers(80_000)).kind).not.toBe("VALUE");
    expect(mapField(text("Desired Salary (maximum)", false), answers(80_000)).kind).not.toBe("VALUE");
  });

  it("is never the model's", () => {
    for (const label of ["Salary Range (maximum)", "to", "and", "-", "through", "or", "to (Work Experience 2)", "*"]) {
      expect(aiBlockReason({ label, kind: "text" }, {} as never), label).not.toBeNull();
    }
    expect(["GPA", "ZIP", "City"].map(isMeaninglessLabel)).toEqual([false, false, false]);
  });

  it("names the yearly salary type by rule, and only the yearly one", () => {
    const field: FieldDescriptor = { key: "t", label: "Desired Salary Type (required)", kind: "combobox", required: true };
    expect(mapField(field, answers(80_000))).toMatchObject({ kind: "VALUE", pick: { kind: "yearlyPay" } });
    expect(mapField(field, answers(30)).kind).not.toBe("VALUE");
    expect(pickSavedAnswer({ kind: "yearlyPay" }, ["Hourly", "Salary", "Daily"])).toBe(1);
    expect(pickSavedAnswer({ kind: "yearlyPay" }, ["Hourly", "Per Year"])).toBe(1);
    expect(pickSavedAnswer({ kind: "yearlyPay" }, ["Salary", "Annual"])).toBeNull();
    expect(pickSavedAnswer({ kind: "yearlyPay" }, ["Hourly", "Weekly"])).toBeNull();
  });
});
