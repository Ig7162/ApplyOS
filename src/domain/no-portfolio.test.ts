import { describe, expect, it } from "vitest";
import { setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "./candidate-answers";
import { mapField, type FieldDescriptor, type FieldKind } from "./form-field-mapping";
import { catalogEntry, savedValue, type SetupSources } from "./setup-catalog";

const none: CandidateAnswers = { firstName: "Ada", lastName: "Lovelace", fullName: "Ada Lovelace", email: "ada@example.com", noPortfolio: true };
const field = (label: string, kind: FieldKind = "text", required = true, over: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ key: "k", label, kind, required, ...over });

describe("a candidate with no portfolio", () => {
  it.each(["Portfolio", "Website", "Personal website", "Portfolio URL", "Please share a link to your portfolio", "GitHub or portfolio"])(
    "writes N/A, marked to check, in a required text box: %s",
    (label) => {
      expect(mapField(field(label), none)).toEqual({ kind: "VALUE", value: "N/A", flag: "check" });
      expect(mapField(field(label, "textarea"), none)).toEqual({ kind: "VALUE", value: "N/A", flag: "check" });
    },
  );

  it("leaves an optional box blank", () => {
    expect(mapField(field("Portfolio", "text", false), none)).toEqual({ kind: "SKIP" });
  });

  it("leaves a link input to the user, however it says it is one", () => {
    expect(mapField(field("Portfolio", "url"), none).kind).toBe("NEEDS_HUMAN");
    expect(mapField(field("Website", "text", true, { placeholder: "https://" }), none).kind).toBe("NEEDS_HUMAN");
  });

  it.each([
    "Describe a project from your portfolio",
    "What would you change on our website?",
    "Portfolio password",
    "Which page of the company website did you find most useful",
  ])("does not write N/A where the box asks for something else: %s", (label) => {
    const result = mapField(field(label, "textarea"), none);
    expect(result.kind === "VALUE" && result.value === "N/A").toBe(false);
  });

  it("still uses the GitHub link where GitHub is accepted", () => {
    expect(mapField(field("GitHub or portfolio"), { ...none, githubUrl: "https://github.com/ada" })).toMatchObject({ value: "https://github.com/ada" });
  });

  it("changes nothing when the choice was never made", () => {
    const unset: CandidateAnswers = { ...none };
    delete unset.noPortfolio;
    expect(mapField(field("Portfolio"), unset).kind).toBe("NEEDS_HUMAN");
  });
});

const resume = (links: { label: string; url: string }[] = []) => ({
  schemaVersion: 1 as const,
  basics: { fullName: "Ada Lovelace", email: "ada@example.com", location: { country: "US" }, links },
  work: [], education: [], skills: [], certifications: [], projects: [],
});
const setup = (facts: object) => ({ facts: setupFactsSchema.parse(facts), private: { clearanceLevel: null }, grants: {} });

describe("the saved choice", () => {
  it("reaches the fillers only while there is no link to give", () => {
    expect(buildCandidateAnswers(resume(), {}, undefined, setup({ noPortfolio: true })).noPortfolio).toBe(true);
    expect(buildCandidateAnswers(resume([{ label: "Portfolio", url: "https://ada.dev" }]), {}, undefined, setup({ noPortfolio: true })).noPortfolio).toBeUndefined();
    expect(buildCandidateAnswers(resume(), {}, undefined, setup({})).noPortfolio).toBeUndefined();
  });

  it("reads as an answer on /setup", () => {
    const sources: SetupSources = { resume: resume(), preferences: {}, common: null, facts: setupFactsSchema.parse({ noPortfolio: true }), private: { clearanceLevel: null } };
    expect(savedValue(catalogEntry("portfolioUrl")!, sources)).toEqual({ values: ["I don't have one"], none: true });
  });
});
