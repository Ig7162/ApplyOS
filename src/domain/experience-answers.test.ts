import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { aiBlockReason } from "./ai-answer";
import { buildCandidateAnswers } from "./candidate-answers";
import { isExperienceYearsLabel, monthsWorked, yearsOption, yearsText } from "./experience-answers";
import { reportEntry } from "./fill-report";
import { mapField, type FieldDescriptor } from "./form-field-mapping";
import { inlineFix } from "./inline-fix";
import { isLearnableQuestion } from "./learned-answers";

const now = new Date("2026-12-24T12:00:00Z");
const resume = (over: Partial<ResumeData> = {}): ResumeData => ({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" }, links: [] },
  work: [{ company: "Ohanafy", title: "Intern", startDate: "2026-06", endDate: "2026-08", highlights: [] }],
  education: [{ institution: "UNCW", degree: "B.S.", field: "Computer Science", endDate: "2026-12" }],
  skills: [], certifications: [], projects: [], ...over,
});
const answers = (r = resume(), referralSource?: string) => ({ ...buildCandidateAnswers(r, {}, undefined), ...(referralSource ? { referralSource } : {}) });
const field = (label: string, kind: FieldDescriptor["kind"], over: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ key: "k", label, kind, required: true, ...over });
const facts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };

describe("years of experience", () => {
  const YEARS = "How many years of relative experience do you have pertaining to this position?*";

  it("comes from the dated jobs, is flagged to check, and never goes to a model", () => {
    expect(mapField(field(YEARS, "text"), answers(), null, now)).toEqual({ kind: "VALUE", value: "Less than 1 year" });
    expect(reportEntry({ label: YEARS, kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Less than 1 year" }).flag).toBe("check");
    expect(aiBlockReason({ label: YEARS, kind: "text" }, facts)).not.toBeNull();
  });

  it("leaves a named technology and an empty history alone", () => {
    expect(isExperienceYearsLabel("How many years of experience do you have with React?")).toBe(false);
    expect(isExperienceYearsLabel("How many years of Java experience do you have?")).toBe(false);
    expect(mapField(field(YEARS, "text"), answers(resume({ work: [] })), null, now).kind).toBe("NEEDS_HUMAN");
  });

  it("counts overlapping months once and picks the range, the higher one on a shared boundary", () => {
    expect(monthsWorked([{ company: "a", title: "t", startDate: "2024-01", endDate: "2024-12", highlights: [] }, { company: "b", title: "t", startDate: "2024-07", endDate: "2025-12", highlights: [] }], now)).toBe(24);
    expect(yearsText(30)).toBe("2");
    expect(yearsOption(24, ["0-2 years", "2-4 years", "5+ years"])).toBe("2-4 years");
    expect(yearsOption(3, ["Less than 1 year", "1-2 years", "3+ years"])).toBe("Less than 1 year");
    expect(yearsOption(30, ["1-2", "3-5"])).toBe("1-2");
    expect(yearsOption(3, ["3+ years"])).toBeNull();
  });
});

describe("highest level of education", () => {
  const Q = "What is the highest level of education that you've completed?";

  it("says what is expected while the degree is in progress, and the level once it is done", () => {
    expect(mapField(field(Q, "textarea"), answers(), null, now)).toEqual({ kind: "VALUE", value: "Bachelor's degree in Computer Science, expected December 2026" });
    expect(mapField(field(Q, "textarea"), answers(), null, new Date("2027-01-05"))).toEqual({ kind: "VALUE", value: "Bachelor's degree" });
    expect(aiBlockReason({ label: Q, kind: "textarea" }, facts)).toBe("NOT_ESTABLISHED");
  });

  it("picks the level on a list, but never claims an unfinished degree as completed", () => {
    const options = ["High School", "Bachelor's Degree", "Master's Degree"];
    expect(mapField(field(Q, "select", { options }), answers(), null, now).kind).toBe("NEEDS_HUMAN");
    expect(mapField(field(Q, "select", { options }), answers(), null, new Date("2027-01-05"))).toEqual({ kind: "VALUE", value: "Bachelor's Degree" });
    expect(mapField(field("Highest level of education", "select", { options }), answers(), null, now)).toEqual({ kind: "VALUE", value: "Bachelor's Degree" });
  });
});

describe("an employee who mentioned the job", () => {
  const Q = "Did a current Decision Technologies employee tell you about this position? If so, what's the employee's name?";

  it("is never asked of a model, left blank when optional, and No only when the source is plainly not a referral", () => {
    expect(aiBlockReason({ label: Q, kind: "text" }, facts)).toBe("EMPLOYER");
    expect(mapField(field(Q, "text", { required: false }), answers(resume(), "LinkedIn"), null, now)).toEqual({ kind: "SKIP" });
    expect(mapField(field(Q, "text"), answers(resume(), "LinkedIn"), null, now)).toEqual({ kind: "VALUE", value: "No" });
    expect(mapField(field(Q, "text"), answers(resume(), "Employee referral"), null, now).kind).toBe("NEEDS_HUMAN");
    expect(mapField(field(Q, "text"), answers(), null, now).kind).toBe("NEEDS_HUMAN");
  });
});

describe("clearance details", () => {
  it.each([
    "If you hold a security clearance, please provide your date of birth, place of birth and Social Security Number",
    "Clearance verification: DOB, birthplace and SSN",
    "Social Security Number",
  ])("stays the user's: %s", (label) => {
    expect(mapField(field(label, "text"), answers(), null, now).kind).toBe("NEEDS_HUMAN");
    expect(aiBlockReason({ label, kind: "text" }, facts)).not.toBeNull();
    const entry = reportEntry({ label, kind: "text", required: true, outcome: "NEEDS_YOU", source: "none", value: "123-45-6789" });
    expect(entry.value).toBeUndefined();
    expect(inlineFix(entry, [entry])).toBeNull();
    expect(isLearnableQuestion({ label, kind: "text" })).toBe(false);
  });
});
