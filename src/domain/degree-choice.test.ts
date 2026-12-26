import { describe, expect, it } from "vitest";
import { resumeDataSchema, commonAnswersSchema, setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers } from "./candidate-answers";
import { degreeQuestion, isOpenDegreeChoice } from "./degree-choice";
import { reportEntry } from "./fill-report";
import { mapField } from "./form-field-mapping";
import { planSave, saveTargetFor, type SaveSources } from "./profile-save";

const LIST = ["High School", "Associate's Degree", "Bachelor of Arts", "Bachelor of Science", "Master of Science"];
const resume = (degree: string) =>
  resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" }, links: [] },
    work: [],
    education: [{ institution: "UNC Wilmington", degree, field: "Computer Science", startDate: "2022-08", endDate: "2026-12" }],
  });
const map = (degree: string, options: string[], kind: "select" | "combobox" = "combobox") =>
  mapField({ key: "d", label: "Degree", kind, required: true, options }, buildCandidateAnswers(resume(degree), {}));

describe("a degree list with two degrees of the saved level", () => {
  it.each(["select", "combobox"] as const)("is the user's, and nothing is tried (%s)", (kind) => {
    expect(map("Bachelor's Degree", LIST, kind)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_MATCHING_OPTION" });
    expect(isOpenDegreeChoice("Degree", LIST)).toBe(true);
    expect(degreeQuestion("Degree", "Bachelor's Degree", LIST)).toBe("Your profile says Bachelor's. Which one is it?");
  });

  it("is answered when the profile names the degree, or only one fits the level", () => {
    expect(map("BS", LIST)).toMatchObject({ kind: "VALUE", value: "Bachelor of Science" });
    expect(map("Bachelor's Degree", ["Bachelor's Degree", "Master's Degree"])).toMatchObject({ kind: "VALUE", value: "Bachelor's Degree" });
    expect(degreeQuestion("Degree", "BS", LIST)).toBeNull();
    expect(degreeQuestion("School", "Bachelor's Degree", LIST)).toBeNull();
  });

  it("offers to save the chosen degree on the matching school, only at the same level", () => {
    const sources = { resume: resume("Bachelor's Degree"), common: commonAnswersSchema.parse({}), preferences: {}, facts: setupFactsSchema.parse({}), private: {} } as unknown as SaveSources;
    const entry = reportEntry({ label: "Degree", kind: "combobox", required: true, outcome: "NEEDS_YOU", source: "none", options: LIST });
    const target = saveTargetFor(entry, [entry], sources)!;
    expect(target).toEqual({ store: "degree", education: 0 });
    expect(planSave(entry, target, ["Bachelor of Arts"], sources)?.value).toBe("Bachelor of Arts");
    expect(planSave(entry, target, ["Master of Science"], sources)).toBeNull();
  });
});
