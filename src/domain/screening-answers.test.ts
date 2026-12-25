import { normalizeGpa } from "./saved-choice";
import { describe, expect, it } from "vitest";
import { commonAnswersSchema, type ResumeData } from "@/db/types";
import { aiBlockReason } from "./ai-answer";
import { buildCandidateAnswers } from "./candidate-answers";
import { isSpokenLanguageLabel, mapField, type FieldKind } from "./form-field-mapping";
import { parseProfileForm } from "./profile-form";
import { chooseSavedOption } from "./saved-choice";

const resume = (gpa?: string): ResumeData => ({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "z@example.test", location: { country: "US" }, links: [] },
  work: [],
  education: [{ institution: "UNCW", ...(gpa ? { gpa } : {}) }],
  skills: [],
  certifications: [],
  projects: [],
});
const answers = (gpa?: string, common: Record<string, unknown> = {}) => buildCandidateAnswers(resume(gpa), {}, commonAnswersSchema.parse(common));
const field = (label: string, kind: FieldKind, options?: string[]) => ({ key: "#q", label, kind, required: true, ...(options ? { options } : {}) });
const HUMAN = { kind: "NEEDS_HUMAN" };

describe("18 or older", () => {
  const LABEL = "At the time of application, are you 18+ years of age?*";
  it("answers Yes/No from the saved answer only", () => {
    expect(mapField(field(LABEL, "combobox"), answers(undefined, { is18OrOlder: true }))).toEqual({ kind: "VALUE", value: "Yes" });
    expect(mapField(field("Are you at least 18?", "select", ["Yes", "No"]), answers(undefined, { is18OrOlder: false }))).toEqual({ kind: "VALUE", value: "No" });
    expect(mapField(field(LABEL, "combobox"), answers())).toMatchObject(HUMAN);
  });
  it("leaves reversed and bundled wordings to the human", () => {
    const a = answers(undefined, { is18OrOlder: true });
    for (const label of ["Are you under 18 years of age?", "Are you at least 18 years old and authorized to work in the US?"]) {
      expect(mapField(field(label, "combobox"), a)).toMatchObject(HUMAN);
    }
  });
  it("is never put to the model", () => {
    const facts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
    for (const label of [LABEL, "Are you 18 or older?", "Are you at least 18?"]) {
      expect(aiBlockReason({ label, kind: "combobox" }, facts)).not.toBeNull();
    }
    expect(aiBlockReason({ label: "Cumulative GPA*", kind: "select" }, facts)).not.toBeNull();
  });
});

describe("GPA", () => {
  const RANGES = ["Below 3.0", "3.0-3.49", "3.5-4.0"];
  it("types the saved GPA, or picks the range holding it", () => {
    expect(mapField(field("Cumulative GPA*", "text"), answers("3.4"))).toEqual({ kind: "VALUE", value: "3.4" });
    expect(mapField(field("Grade Point Average", "select", RANGES), answers("3.4"))).toEqual({ kind: "VALUE", value: "3.0-3.49" });
    expect(mapField(field("GPA", "combobox"), answers("3.4"))).toEqual({ kind: "VALUE", value: "3.4", choose: "gpa" });
    expect(chooseSavedOption("gpa", ["3.0 - 3.5", "3.5 - 4.0"], "3.5")).toBe(1);
    expect(chooseSavedOption("gpa", ["Below 3.0", "3.0+"], "2.8")).toBe(0);
    expect(chooseSavedOption("gpa", ["Above 3.5", "Prefer not to say"], "3.5")).toBeNull();
  });
  it("hands off when blank, malformed or about another GPA", () => {
    for (const gpa of [undefined, "4.5/4.0", "5.5"]) expect(mapField(field("Cumulative GPA*", "text"), answers(gpa))).toMatchObject(HUMAN);
    expect(mapField(field("High school GPA", "text"), answers("3.4"))).toMatchObject(HUMAN);
  });
  it("drops the scale from a saved GPA and rejects one above its scale or 5.0", () => {
    expect(normalizeGpa("3.4/4.0")).toBe("3.4");
    expect(normalizeGpa(" 3.40 / 4.00 ")).toBe("3.40");
    expect(normalizeGpa("4.5/5.0")).toBe("4.5");
    for (const bad of ["4.1/4.0", "5.1", "5.1/6", "3.4/10", "3.4/100", "3.4/", "three"]) expect(normalizeGpa(bad)).toBeNull();
  });
  it("answers a 4.0-scale question from a value saved with its scale", () => {
    for (const label of ["GPA (on a 4.0 scale)*", "What is your cumulative GPA on a 4.0 scale?"]) {
      expect(mapField(field(label, "text"), answers("3.40 / 4.00"))).toEqual({ kind: "VALUE", value: "3.40" });
    }
  });
  it("the profile form rejects a GPA that is not a plain number", () => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ fullName: "Z", email: "z@example.test", country: "US", "edu.0.institution": "UNCW", "edu.0.gpa": "three" })) fd.set(k, v);
    expect(parseProfileForm(fd)).toMatchObject({ ok: false, fieldErrors: { "education.0.gpa": expect.any(String) } });
    fd.set("edu.0.gpa", "3.40 / 4.00");
    fd.set("is18OrOlder", "yes");
    fd.set("preferredCodingLanguage", " Python ");
    expect(parseProfileForm(fd)).toMatchObject({ ok: true, value: { commonAnswers: { is18OrOlder: true, preferredCodingLanguage: "Python" } } });
  });
});

describe("preferred coding language", () => {
  const LABEL = "If you were to join us for a technical interview, what is your preferred coding language we should know?*";
  const python = answers(undefined, { preferredCodingLanguage: "Python", languages: ["English"] });
  it("is not taken for a spoken-language question", () => {
    expect(isSpokenLanguageLabel(LABEL)).toBe(false);
    expect(mapField(field(LABEL, "combobox"), python)).toEqual({ kind: "VALUE", value: "Python", choose: "codingLanguage" });
    expect(mapField(field("Which language would you like to use?", "text"), python)).toEqual({ kind: "VALUE", value: "Python" });
    expect(mapField(field("Years of experience in your preferred coding language", "text"), python)).toMatchObject(HUMAN);
  });
  it("matches by name and keeps C, C++ and C# apart", () => {
    expect(mapField(field(LABEL, "select", ["Java", "Python 3"]), python)).toEqual({ kind: "VALUE", value: "Python 3" });
    expect(chooseSavedOption("codingLanguage", ["Java", "Python"], "Python 3")).toBe(1);
    expect(chooseSavedOption("codingLanguage", ["C", "C++", "C#"], "C++")).toBe(1);
    expect(chooseSavedOption("codingLanguage", ["C#", "Java"], "C++")).toBeNull();
    expect(chooseSavedOption("codingLanguage", ["JavaScript", "Ruby"], "Java")).toBeNull();
    expect(chooseSavedOption("codingLanguage", ["Python 2", "Python 3"], "Python")).toBe(1); // several versions of one language: the newest
  });
  it("hands off when nothing is saved", () => {
    expect(mapField(field(LABEL, "combobox"), answers())).toMatchObject(HUMAN);
  });
});
