import { describe, expect, it } from "vitest";
import { applicationPreferencesSchema, resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "./candidate-answers";
import { mapField, mapRankedCheckboxes } from "./form-field-mapping";
import { chooseSavedOption } from "./saved-choice";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "z@example.test", location: { country: "US" }, links: [] },
  work: [{ company: "A", title: "Software Intern", startDate: "2025-05", endDate: "2025-08", highlights: [] }],
  education: [{ institution: "UNC", degree: "Bachelor of Science", endDate: "2026-12", gpa: "3.7" }],
});
const answers: CandidateAnswers = { ...buildCandidateAnswers(resume, applicationPreferencesSchema.parse({})), clearanceLevel: "none", usCitizen: true };
const combobox = (label: string) => mapField({ key: "k", label, kind: "combobox", required: true }, answers);
const picked = (label: string, options: string[]) => {
  const r = combobox(label);
  if (r.kind !== "VALUE" || !r.choose || typeof r.value !== "string") return null;
  const at = chooseSavedOption(r.choose, options, r.value);
  return at === null ? null : options[at];
};

describe("answers picked from a list read on the page", () => {
  it.each([
    [["Secret", "Top Secret", "N/A"], "N/A"],
    [["Secret", "I do not have a clearance", "Not applicable"], "I do not have a clearance"],
    [["Active Secret", "No active security clearance"], "No active security clearance"],
    [["None", "Secret"], "None"],
  ])("clearance none in %j", (options, want) => expect(picked("Active Security Clearance(s)*", options)).toBe(want));

  it.each(["Other/Not Applicable", "N/A", "Not applicable/Do not recall"])("graduate GPA takes %s", (none) => {
    expect(picked("GPA (Graduate)*", ["3.5 - 4.0", none])).toBe(none);
  });

  it("takes a numbered citizen option", () => {
    const options = ["1) U.S. citizen or national of the United States", "2) U.S. lawful permanent resident", "3) Other"];
    expect(picked("Citizenship Status*", options)).toBe(options[0]);
  });

  it("answers years outside internships with 0", () => {
    const label = "How many years of relevant work experience do you have (excluding internships) *";
    expect(picked(label, ["0", "1", "2", "10+"])).toBe("0");
    expect(picked(label, ["None", "1-2 years", "3+ years"])).toBe("None");
  });

  it("ticks only the none box of a clearance list", () => {
    const field = { label: "Active Security Clearance(s) *", required: true };
    expect(mapRankedCheckboxes({ ...field, options: ["Secret", "TS/SCI", "No active clearance"] }, answers)).toEqual({ kind: "VALUE", value: ["No active clearance"] });
    expect(mapRankedCheckboxes({ ...field, options: ["Secret", "TS/SCI"] }, answers)).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(mapRankedCheckboxes({ ...field, options: ["Secret", "None"] }, { ...answers, clearanceLevel: "secret" })).toBeNull();
  });
});
