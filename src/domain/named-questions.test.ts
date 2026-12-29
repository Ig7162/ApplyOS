import { describe, expect, it } from "vitest";
import { commonAnswersSchema, EMPTY_SETUP_FACTS, resumeDataSchema, setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers } from "./candidate-answers";
import { mapField, type FieldDescriptor } from "./form-field-mapping";
import { industryName, monthOf, namedKey, namedTitle, ratingIndex } from "./named-questions";
import { classifySetupQuestion, namedValue, withNamed } from "./setup-questions";

const resume = resumeDataSchema.parse({ schemaVersion: 1, basics: { fullName: "Sam Doe", email: "sam@example.com", location: { country: "US" } } });
const answers = (facts: object) => buildCandidateAnswers(resume, {}, commonAnswersSchema.parse({}), { facts: setupFactsSchema.parse(facts), private: { clearanceLevel: null }, grants: {} });
const YN = ["Yes", "No"];
const ask = (label: string, facts: object, kind: FieldDescriptor["kind"] = "radio", options: string[] | undefined = YN) => {
  const r = mapField({ key: "k", label, kind, required: true, ...(options && kind !== "text" ? { options } : {}) }, answers(facts), null, new Date("2026-12-29T15:00:00Z"));
  return r.kind === "VALUE" ? r.value : r.kind;
};
const keyOf = (label: string): string | null => {
  const q = classifySetupQuestion(label);
  return q && (q.id === "ratings" || q.id === "industries" || q.id === "startMonths") ? namedKey(q) : null;
};

describe("one question, many wordings", () => {
  it.each([
    "How would you rate your Python skills on a scale of 1 to 5?",
    "Rate your proficiency in Python (1 = beginner, 5 = expert)",
    "On a scale of 1-5 (5 being the highest), how would you rate your proficiency with Python? *",
    "Please rate your Python programming skills from 1 to 5",
  ])("%s", (label) => expect(keyOf(label)).toBe("ratings:python"));

  it.each(["Will you be available to begin full-time employment in September 2027?*✱", "Can you start full time in September 2027?", "Are you available to start full-time in September 2027?"])(
    "%s", (label) => expect(keyOf(label)).toBe("startMonths:2027-09:full"),
  );

  it.each(["Do you have experience in the pharmaceutical industry?", "Do you have pharma experience?", "Do you have any prior experience in pharma?", "Have you worked in the pharmaceutical industry?"])(
    "%s", (label) => expect(keyOf(label)).toBe("industries:pharmaceutical"),
  );

  it("asks it in plain words", () => {
    const title = (label: string) => namedTitle(classifySetupQuestion(label) as never);
    expect(title("Rate your python skills from 1 to 5")).toBe("How do you rate your Python, from 1 to 5?");
    expect(title("Can you start full time in September 2027?")).toBe("Can you start full time in September 2027?");
    expect(title("Do you have pharma experience?")).toBe("Do you have any experience in the pharmaceutical industry?");
  });
});

describe("another question stays another question", () => {
  it.each([
    "On a scale of 1-10, how would you rate your Python skills?",
    "How would you rate your Python skills on a scale of 1 to 5, with 1 being the highest?",
    "Rate your proficiency in Python (1 = expert, 5 = beginner)",
    "Rate your Python, Java skills from 1 to 5",
    "How would you rate your Python and SQL skills on a scale of 1 to 5?",
    "Rate each of the following technologies from 1 to 5",
    "Can you start by September 2027?",
    "Can you start in September?",
    "Are you unable to start in September 2027?",
    "Can you start full time in September 2027 in our Houston office?",
    "Do you have pharma or life sciences experience?",
    "Do you have 5 years of experience in the pharmaceutical industry?",
    "Have you worked with pharmaceutical clients?",
    "Do you have experience in the cloud space?",
  ])("%s", (label) => expect(keyOf(label)).toBeNull());

  it("keeps a full-time start apart from any start, and one month from the next", () => {
    expect(new Set(["Can you start in September 2027?", "Can you start full time in September 2027?", "Can you start full time in October 2027?"].map(keyOf)).size).toBe(3);
  });
});

describe("what is filled in", () => {
  const LABEL = "How would you rate your Python skills on a scale of 1 to 5?";
  const five = { ratings: [{ name: "Python", level: 5 }] };

  it("picks the saved rating from a list of one to five", () => {
    expect(ask(LABEL, five, "select", ["Select...", "1 - Beginner", "2", "3", "4", "5 - Expert"])).toBe("5 - Expert");
    expect(ask(LABEL, five, "text")).toBe("5");
    expect(ask("How would you rate your Java skills on a scale of 1 to 5?", five, "text")).toBe("NEEDS_HUMAN");
  });

  it("never from another scale, or one that runs the other way", () => {
    expect(ratingIndex(["1", "2", "3", "4", "5", "6"], 5)).toBeNull();
    expect(ratingIndex(["1 - Expert", "2", "3", "4", "5 - Beginner"], 5)).toBeNull();
    expect(ratingIndex(["0", "1-2 years", "3-4 years", "4+ years", "5 years"], 5)).toBeNull();
    expect(ratingIndex(["5", "4", "3", "2", "1"], 5)).toBe(0);
    // Nothing says the box takes 1 to 5.
    expect(ask("How would you rate your Python skills?", five, "text")).toBe("NEEDS_HUMAN");
  });

  it("answers what the saved answer settles, and no more", () => {
    const pharma = (yes: boolean) => ({ industries: [{ name: "pharmaceutical", yes }] });
    expect(ask("Do you have pharma experience?", pharma(true))).toBe("Yes");
    // Some experience need not be work.
    expect(ask("Have you worked in the pharmaceutical industry?", pharma(true))).toBe("NEEDS_HUMAN");
    expect(ask("Have you worked in the pharmaceutical industry?", pharma(false))).toBe("No");
    expect(ask("Have you led a project?", { ledProject: true })).toBe("Yes");
    expect(ask("Have you led a software project?", { ledProject: true })).toBe("NEEDS_HUMAN");
    expect(ask("Have you led a software project?", { ledProject: false })).toBe("No");
    expect(ask("Have you led a team?", { ledProject: true })).toBe("NEEDS_HUMAN");
  });

  it("answers the month asked about only", () => {
    const facts = { startMonths: [{ month: "2027-09", fullTime: true, yes: true }] };
    expect(ask("Will you be available to begin full-time employment in September 2027?", facts)).toBe("Yes");
    expect(ask("Will you be available to begin full-time employment in October 2027?", facts)).toBe("NEEDS_HUMAN");
    // A yes or no question, never a date.
    const saved = { ...answers({}), earliestStartDate: "2027-01-11" };
    expect(mapField({ key: "k", label: "Are you available to start full-time in September 2027?", kind: "text", required: true }, saved).kind).toBe("NEEDS_HUMAN");
  });
});

describe("saving one of them", () => {
  it("replaces that one and keeps the rest", () => {
    const python = classifySetupQuestion("Rate your Python skills from 1 to 5") as Parameters<typeof withNamed>[0];
    const before = setupFactsSchema.parse({ weekends: true, ratings: [{ name: "python", level: 3 }, { name: "SQL", level: 4 }] });
    expect(namedValue(python, before)).toBe("3");
    expect(withNamed(python, "5", before)).toMatchObject({ weekends: true, ratings: [{ name: "SQL", level: 4 }, { name: "Python", level: 5 }] });
    expect(withNamed(python, "6", before)).toBeNull();
    expect(namedValue(python, EMPTY_SETUP_FACTS)).toBeNull();
  });

  it("reads what is typed on /setup", () => {
    expect(industryName("Pharma")).toBe("pharmaceutical");
    expect(monthOf("Sept 2027")).toBe("2027-09");
    expect(monthOf("Fall 2027")).toBeNull();
    expect(monthOf("sep 2027")).toBe("2027-09");
    expect(monthOf("September 2027")).toBe("2027-09");
  });
});
