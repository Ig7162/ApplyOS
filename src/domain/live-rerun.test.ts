import { describe, expect, it } from "vitest";
import { commonAnswersSchema, resumeDataSchema, setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "./candidate-answers";
import { disciplineAlternates, mapField, type FieldDescriptor } from "./form-field-mapping";
import { chooseZipSuggestion } from "./home-address";
import { pickSavedAnswer } from "./saved-answers";
import { chooseSavedOption, searchTextFor } from "./saved-choice";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Sam Doe", email: "sam@example.com", location: { country: "US" }, links: [] },
  education: [{ institution: "State University", degree: "Bachelor of Science", field: "Computer Science", startDate: "2022-08", endDate: "2026-12" }],
});
const answers: CandidateAnswers = { ...buildCandidateAnswers(resume, {}, commonAnswersSchema.parse({})), setup: setupFactsSchema.parse({ relativesAtEmployers: false, travelPercent: 25 }) };

const field = (label: string, kind: FieldDescriptor["kind"] = "radio", options: string[] = ["Yes", "No"]): FieldDescriptor => ({
  key: "k", label, kind, required: true, ...(kind === "radio" || kind === "select" ? { options } : {}),
});
const value = (f: FieldDescriptor, a = answers) => {
  const r = mapField(f, a);
  return r.kind === "VALUE" ? r.value : r.kind;
};

describe("a saved list of coding languages", () => {
  const options = ["C", "C++", "Java", "Python 3"];
  it.each([
    ["Python, Java", "Python 3"],
    ["Rust / Java", "Java"],
    ["Go or C++", "C++"],
    ["Ruby & C", "C"],
    ["C/C++", "C"],
    ["Ruby and Python", "Python 3"],
  ])("%s takes the first that fits", (saved, expected) => {
    expect(options[chooseSavedOption("codingLanguage", options, saved) ?? -1]).toBe(expected);
  });

  it("keeps an option that is the whole text, and types one language", () => {
    expect(chooseSavedOption("codingLanguage", ["C/C++", "Java"], "C/C++")).toBe(0);
    expect(searchTextFor("codingLanguage", "Python, Java")).toBe("Python");
    const a = { ...answers, preferredCodingLanguage: "Python, Java" };
    expect(value(field("Preferred programming language", "text"), a)).toBe("Python");
    expect(value(field("What is your preferred programming language? List all that apply", "text"), a)).toBe("Python, Java");
    expect(value(field("Preferred programming language", "select", options), a)).toBe("Python 3");
  });
});

describe("relatives, travel, high school, discipline, ZIP", () => {
  it("reads relative(s) at a named company", () => {
    expect(value(field("Do you have relative(s) at Jack Henry *"))).toBe("No");
    expect(value(field("Do you have relative(s) at home who need care?"))).not.toBe("No");
  });

  const travel = (options: string[], percent: number) => {
    const i = pickSavedAnswer({ kind: "travel", percent }, options);
    return i === null ? null : options[i];
  };
  it("never agrees to more travel than saved", () => {
    expect(travel(["0-25%", "26-50%", "51-75%"], 25)).toBe("0-25%");
    expect(travel(["0-25", "26-50", "51-75"], 25)).toBe("0-25");
    expect(travel(["Up to 25%", "Up to 50%"], 30)).toBe("Up to 25%");
    expect(travel(["0%", "25%", "50%"], 25)).toBe("25%");
    expect(travel(["0-50%", "51-100%"], 25)).toBeNull();
    expect(travel(["10-25%", "0-25%"], 25)).toBeNull();
  });

  it("answers a GED or high school minimum from a college entry only", () => {
    const label = "This position requires a minimum of a GED or high school diploma. Do you meet this requirement *";
    expect(value(field(label))).toBe("Yes");
    expect(value(field(label), { ...answers, history: undefined })).not.toBe("Yes");
    expect(value(field("Do you have a high school diploma and 3 years of experience?"))).not.toBe("Yes");
    expect(value(field("Do you have a bachelor's degree or high school diploma?"))).not.toBe("Yes");
  });

  it("knows the usual names of computer science", () => {
    expect(disciplineAlternates("Computer Science")).toEqual(["Computer and Information Science", "Computer Sciences"]);
    expect(disciplineAlternates("History")).toEqual([]);
  });

  it("needs the city, and the county when there are several", () => {
    const rows = ["28401, Wilmington, NC, New Hanover", "28401, Wilmington, NC, Pender"];
    const saved = { postalCode: "28401-0001", city: "Wilmington" };
    expect(chooseZipSuggestion(rows, { ...saved, county: "Pender County" })).toBe(1);
    expect(chooseZipSuggestion(rows, saved)).toBeNull();
    expect(chooseZipSuggestion(rows.slice(0, 1), saved)).toBe(0);
    expect(chooseZipSuggestion(rows.slice(0, 1), { postalCode: "28401", city: "Raleigh" })).toBeNull();
    expect(chooseZipSuggestion(["284010, Wilmington"], saved)).toBeNull();
  });
});
