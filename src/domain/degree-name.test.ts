import { describe, expect, it } from "vitest";
import { commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { mapWorkdayField } from "@/worker/automation/workday/rules";
import { buildCandidateAnswers } from "./candidate-answers";
import { chooseComboboxOption, degreeLevelOption, degreeName, mapField } from "./form-field-mapping";

const OPTIONS = ["Diploma - High School/GED", "Associate of Arts", "Bachelor of Arts", "Master of Arts", "Doctorate", "Bachelor of Science", "Associate of Science", "Master of Business Administration", "Master of Science", "Graduate Certificate"];

const answers = (degree: string) =>
  buildCandidateAnswers(
    resumeDataSchema.parse({ schemaVersion: 1, basics: { fullName: "J D", email: "j@example.com", location: { country: "US" } }, education: [{ institution: "UNC Wilmington", degree, endDate: "2026-12" }] }),
    {},
    commonAnswersSchema.parse({}),
  );

describe("the exact degree", () => {
  it.each(["BS", "B.S.", "BSc", "BS in Computer Science", "Bachelor of Science"])("%s is the Bachelor of Science", (degree) => {
    expect(degreeName(degree)).toBe("Bachelor of Science");
    expect(degreeLevelOption(degree, OPTIONS)).toBe("Bachelor of Science");
    const field = { key: "d", label: "Degree Type", kind: "select" as const, required: true, options: OPTIONS };
    expect(mapField(field, answers(degree))).toMatchObject({ kind: "VALUE", value: "Bachelor of Science" });
  });

  it.each([["BA", "Bachelor of Arts"], ["M.S.", "Master of Science"], ["MA", "Master of Arts"], ["MBA", "Master of Business Administration"], ["AA", "Associate of Arts"], ["AS", "Associate of Science"], ["PhD", "Doctorate"]])("%s picks %s", (degree, option) => {
    expect(degreeLevelOption(degree, OPTIONS)).toBe(option);
  });

  it("leaves a bare level to the user where two degrees share it, and never takes the other one", () => {
    expect(degreeLevelOption("Bachelor's", OPTIONS)).toBeNull();
    expect(degreeLevelOption("Bachelor's Degree", OPTIONS)).toBeNull();
    expect(degreeLevelOption("BS", ["Bachelor of Arts", "Master of Science"])).toBeNull();
    expect(degreeLevelOption("BS", ["Bachelor's Degree", "Master's Degree"])).toBe("Bachelor's Degree");
    const field = { key: "d", label: "Degree Type", kind: "select" as const, required: true, options: OPTIONS };
    expect(mapField(field, answers("Bachelor's")).kind).toBe("NEEDS_HUMAN");
  });

  it("works in a repeated education panel and a list not read yet", () => {
    const entry = { section: "education" as const, index: 0 };
    const result = mapWorkdayField({ label: "Degree Type (Education 1)", kind: "combobox", required: true, entry } as unknown as Parameters<typeof mapWorkdayField>[0], { answers: answers("BS in Computer Science"), eeo: null, step: undefined, assigned: { experience: new Map(), education: new Map([[0, 0]]) } });
    if (!result || result === "IGNORE" || result.kind !== "VALUE") throw new Error("no value");
    // The actor tries each wording in turn: only the exact degree is in this list.
    const picks = [String(result.value), ...(result.alt ?? [])].map((wanted) => chooseComboboxOption(OPTIONS, wanted, [], "contains"));
    expect(picks.find((i) => i !== null)).toBe(OPTIONS.indexOf("Bachelor of Science"));
    expect(result.alt).not.toContain("Bachelor");
  });
});
