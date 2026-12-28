/** Basic fields live forms left blank although the profile holds the answer. */
import { describe, expect, it } from "vitest";
import { commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "./candidate-answers";
import { mapField, mapRankedCheckboxes, type FieldDescriptor } from "./form-field-mapping";
import { chooseSavedOption } from "./saved-choice";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Sam Lee", email: "sam@example.com", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [{ company: "Acme", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [{ institution: "University of North Carolina Wilmington", degree: "Bachelor's", field: "Computer Science", startDate: "2023-08", endDate: "2026-12" }],
});
const a = buildCandidateAnswers(resume, { earliestStartDate: "2027-01-04" }, commonAnswersSchema.parse({ referralSource: "SimplifyJobs", pronouns: "he/him" }));
const now = new Date("2026-12-28");
const ask = (label: string, kind: FieldDescriptor["kind"] = "text", options?: string[]) => {
  const r = mapField({ key: "k", label, kind, required: true, ...(options ? { options } : {}) }, a, null, now);
  return r.kind === "VALUE" ? r.value : null;
};

describe("saved answers under other wordings", () => {
  it("graduation year and major", () => {
    expect(ask("Graduation year")).toBe("2026");
    expect(ask("Graduation Year", "select", ["2025", "2026", "2027"])).toBe("2026");
    expect(ask("What is your major?")).toBe("Computer Science");
    expect(ask("High school graduation year")).toBeNull();
  });
  it("earliest start", () => {
    for (const label of ["When would you like to start?", "What is the earliest you could start?", "Earliest you could start"]) expect(ask(label)).toBe("January 4, 2027");
    expect(ask("When would you like to start your interview?")).toBeNull();
  });
  it("still in school after a date", () => {
    expect(ask("Will you still be in school after January 31, 2027?", "radio", ["Yes", "No"])).toBe("No");
    expect(ask("Will you still be enrolled in school after August 1 2026?", "radio", ["Yes", "No"])).toBe("Yes");
    expect(ask("Will you still be in school after December 2026?", "radio", ["Yes", "No"])).toBeNull();
  });
  it("professional software experience only while all jobs together are under a year", () => {
    expect(ask("How many years of professional software engineering experience do you have?", "radio", ["0-1", "1-3", "3+"])).toBe("0-1");
    expect(ask("Years of software experience", "radio", ["0-1", "1-3"])).toBeNull();
  });
  it("a former employer with no saved job there", () => {
    expect(ask("Are you a former Adobe employee?", "select", ["Yes", "No"])).toBe("No");
    expect(ask("Are you a former Acme employee?", "select", ["Yes", "No"])).toBeNull();
    expect(ask("Are you a former Government employee?", "select", ["Yes", "No"])).toBeNull();
  });
  it("SimplifyJobs is a job board", () => {
    expect(ask("How did you hear about this role?", "select", ["LinkedIn", "Job Board", "Other"])).toBe("Job Board");
  });
  it("pronoun tick boxes", () => {
    expect(mapRankedCheckboxes({ label: "Preferred Pronouns*", required: true, options: ["He/him/his", "She/her/hers", "They/them"] }, a)).toEqual({ kind: "VALUE", value: ["He/him/his"] });
  });
});

describe("a graduation list without the month", () => {
  const pick = (options: string[]) => options[chooseSavedOption("graduation", options, "December 2026") ?? -1] ?? null;
  it("takes the month or term that holds it, else 'not listed'", () => {
    expect(pick(["May 2026", "December 2026", "My graduation date is not listed"])).toBe("December 2026");
    expect(pick(["Spring 2026", "Fall 2026", "Spring 2027"])).toBe("Fall 2026");
    expect(pick(["May 2026", "May 2027", "My graduation date is not listed"])).toBe("My graduation date is not listed");
  });
  it("keeps a decorated month entry", () => {
    expect(pick(["May 2026", "December 2026 (expected)"])).toBe("December 2026 (expected)");
    expect(pick(["December 2026 or later", "My graduation date is not listed"])).toBeNull();
  });
  it("never says 'not listed' beside an entry that might cover it", () => {
    expect(pick(["2027 or earlier", "My graduation date is not listed"])).toBeNull();
    expect(pick(["Fall 2025 - Spring 2027", "My graduation date is not listed"])).toBeNull();
    expect(pick(["May 2027"])).toBeNull();
  });
});
