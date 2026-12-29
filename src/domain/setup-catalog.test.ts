import { describe, expect, it } from "vitest";
import { commonAnswersSchema, EMPTY_SETUP_FACTS, resumeDataSchema, setupFactsSchema, type ApplicationPreferences } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers, type SetupInput } from "./candidate-answers";
import { mapField, rulesRecognize, type FieldDescriptor } from "./form-field-mapping";
import { catalogIdFor, parseSetupAnswer, savedValue, SETUP_CATALOG, SETUP_GROUPS } from "./setup-catalog";
import { isSetupFactQuestion } from "./setup-questions";

const resume = resumeDataSchema.parse({ schemaVersion: 1, basics: { fullName: "Sam Doe", email: "sam@example.com", location: { country: "US" }, links: [] } });

const FACTS = setupFactsSchema.parse({
  preferredName: "Sammy", travelPercent: 25, nightShifts: true, weekends: true, overtime: true, onCall: true, driversLicense: true,
  reliableTransport: true, reliableInternet: true, needsRelocationAssistance: false, openToContract: true, openToPartTime: false,
  openToInternship: true, holidays: true, relativeAtFinancialFirm: false, referralSecondChoice: "Company website", currentlyEmployed: true, contactCurrentEmployer: false, currentlyEnrolled: true, relativesAtEmployers: false,
  workedForGovernment: false, debarred: false, otherPaidWork: false, textsOk: true, livedInUsThreeOfFive: true,
  highestCompletedEducation: "bachelor", certifications: ["AWS Cloud Practitioner"],
  ledProject: true, ratings: [{ name: "Python", level: 4 }], industries: [{ name: "healthcare", yes: false }], startMonths: [{ month: "2027-09", fullTime: true, yes: true }],
  technologies: [{ name: "React", years: 2 }, { name: "C++", years: 0 }, { name: "Go", years: 0.5 }],
  linkedinUrl: "https://linkedin.com/in/sam", githubUrl: "https://github.com/sam", portfolioUrl: "https://sam.example.com",
});
const COMMON = commonAnswersSchema.parse({
  authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false, is18OrOlder: true, inOfficeOk: "hybrid_ok",
  residenceState: "North Carolina", referralSource: "LinkedIn", previouslyEmployedAtEmployer: false, noOutsideApplications: true,
  pronouns: "they/them", languages: ["English"], preferredCodingLanguage: "Python", locationPreferences: ["Raleigh"],
  engineeringInterests: ["Backend"], offerDeadline: { hasDeadline: false }, usCitizen: true, citizenshipCountries: ["United States"],
  heldH1B: false, nonCompete: false, governmentOfficial: false, relativeOfGovernmentOfficial: false, conflictOfInterest: false,
  referredBySeniorLeader: false, aiToolsUsage: "daily", residencyAfterCitizenship: false,
});
const PREFS: ApplicationPreferences = { willingToRelocate: true, earliestStartDate: "2027-01-04", salaryExpectation: { min: 90000, currency: "USD" }, noticePeriodDays: 14, remotePreference: "HYBRID" };
const SETUP: SetupInput = { facts: FACTS, private: { clearanceLevel: "none", addressLine1: "12 Test Street", addressLine2: "Apt 4", county: "Wake" }, grants: {} };

const answers: CandidateAnswers = { ...buildCandidateAnswers(resume, PREFS, COMMON, SETUP), appliedCompanyKeys: new Set<string>() };
const unset = buildCandidateAnswers(resume, {}, commonAnswersSchema.parse({}));

const field = (label: string, kind: FieldDescriptor["kind"] = "radio", options = ["Yes", "No"]): FieldDescriptor => ({
  key: "k", label, kind, required: true, ...(kind === "radio" || kind === "select" ? { options } : {}),
});
const value = (label: string, kind?: FieldDescriptor["kind"], options?: string[], a = answers) => {
  const r = mapField(field(label, kind, options), a);
  return r.kind === "VALUE" ? r.value : r.kind;
};

describe("setup catalog", () => {
  it("has unique ids and groups of at most four", () => {
    expect(new Set(SETUP_CATALOG.map((e) => e.id)).size).toBe(SETUP_CATALOG.length);
    expect(SETUP_CATALOG.length).toBeLessThan(150);
    for (const g of SETUP_GROUPS) expect(g.entries.length).toBeLessThanOrEqual(4);
  });

  // The second choice has no wording of its own: it rides on "how did you hear" (live-test-3.test.ts).
  it.each(SETUP_CATALOG.filter((e) => e.id !== "referralSecondChoice").map((e) => [e.id, e] as const))("%s is wired to a rule", (_id, e) => {
    const { label, kind, options } = e.example;
    const f: FieldDescriptor = { key: "k", label, kind, required: true, ...(options ? { options } : {}) };
    expect(mapField(f, answers)).toMatchObject({ kind: "VALUE" });
    // Without a saved answer nothing is filled (a preferred name falls back to the first name, as it always did).
    if (e.id !== "preferredName") expect(mapField(f, unset).kind).not.toBe("VALUE");
    expect(catalogIdFor(f, { facts: FACTS, certificationNames: answers.certificationNames ?? [] })).toBe(e.id);
  });

  it("shows unset as unset and No as No", () => {
    const sources = { resume, preferences: {}, common: commonAnswersSchema.parse({ nonCompete: false }), facts: EMPTY_SETUP_FACTS, private: { clearanceLevel: null } };
    const at = (id: string) => savedValue(SETUP_CATALOG.find((e) => e.id === id)!, sources);
    expect(at("nonCompete")).toEqual({ values: ["no"] });
    expect(at("heldH1B")).toBeNull();
  });

  it("validates posted answers", () => {
    const e = (id: string) => SETUP_CATALOG.find((x) => x.id === id)!;
    expect(parseSetupAnswer(e("technologies"), ["React: 2\nC#: 0.5"])).toEqual({ ok: true, value: [{ name: "React", years: 2 }, { name: "C#", years: 0.5 }] });
    expect(parseSetupAnswer(e("technologies"), ["React two"]).ok).toBe(false);
    expect(parseSetupAnswer(e("ratings"), ["python: 5\nPublic speaking: 3"])).toEqual({ ok: true, value: [{ name: "Python", level: 5 }, { name: "Public speaking", level: 3 }] });
    expect(parseSetupAnswer(e("ratings"), ["Python: 9"]).ok).toBe(false);
    expect(parseSetupAnswer(e("industries"), ["Pharma: no; Healthcare: yes"])).toEqual({ ok: true, value: [{ name: "pharmaceutical", yes: false }, { name: "healthcare", yes: true }] });
    expect(parseSetupAnswer(e("startMonths"), ["September 2027 full time: yes"])).toEqual({ ok: true, value: [{ month: "2027-09", fullTime: true, yes: true }] });
    expect(parseSetupAnswer(e("startMonths"), ["Fall 2027: yes"]).ok).toBe(false);
    // What is shown is read back as it was.
    for (const id of ["ratings", "industries", "startMonths"]) {
      const shown = savedValue(e(id), { resume, preferences: {}, common: null, facts: FACTS, private: { clearanceLevel: null } })!.values;
      expect(parseSetupAnswer(e(id), [shown.join("\n")])).toEqual({ ok: true, value: FACTS[id as "ratings"] });
    }
    expect(parseSetupAnswer(e("linkedinUrl"), ["javascript:alert(1)"]).ok).toBe(false);
    expect(parseSetupAnswer(e("weekends"), [""])).toEqual({ ok: true, value: undefined });
    expect(parseSetupAnswer(e("travelPercent"), ["33"]).ok).toBe(false);
  });
});

describe("setup questions are strict", () => {
  it.each([
    "Are you unable to work weekends?",
    "Are you willing to work weekends without overtime pay?",
    "Are you able to work weekends and public transport strikes?",
    "If hired, can you work weekends?",
    "Do you not have a valid driver's license?",
    "Do you have a valid driver's license and a clean driving record?",
    "Are you willing to travel to our office for an interview?",
    "May we contact your current employer and references?",
    "Do you have any relatives who work at Initech or a government agency?",
    "Do you have an active security clearance or the ability to obtain one?",
    "Are you able to obtain a security clearance?",
    "Do you have 3+ years of experience with React and Node?",
    "Do you have a bachelor's degree or equivalent experience?",
  ])("leaves %s to the user", (label) => {
    expect(value(label)).toBe("NEEDS_HUMAN");
  });

  it("answers thresholds from the saved numbers", () => {
    expect(value("Are you willing to travel up to 50% of the time?")).toBe("No");
    expect(value("Are you willing to travel up to 10%?")).toBe("Yes");
    expect(value("Do you have 3+ years of experience with React?")).toBe("No");
    expect(value("Do you have at least 2 years of professional experience with React?")).toBe("Yes");
    expect(value("Do you have professional experience with C++?")).toBe("No");
    // School work may count here, and the saved years do not include it.
    expect(value("Do you have experience with C++?")).toBe("NEEDS_HUMAN");
    expect(value("How many years of experience do you have with React?", "select", ["0-1", "1-3", "4+"])).toBe("1-3");
    expect(value("How many years of experience do you have with Go?", "select", ["None", "Less than 1 year", "1+"])).toBe("Less than 1 year");
    expect(value("How many years of experience do you have with Rust?", "text")).toBe("NEEDS_HUMAN");
    expect(value("Do you have a master's degree?")).toBe("No");
    expect(value("Do you have an AWS Cloud Practitioner certification?")).toBe("Yes");
    expect(value("Do you have a PMP certification?")).toBe("NEEDS_HUMAN");
  });

  it("answers bundled evenings and weekends only when both are yes", () => {
    expect(value("Are you willing to work evenings and weekends?")).toBe("Yes");
    const one = { ...answers, setup: { ...FACTS, nightShifts: false } };
    expect(value("Are you willing to work evenings and weekends?", "radio", undefined, one)).toBe("NEEDS_HUMAN");
  });

  it("never matches an option loosely", () => {
    expect(value("What is your notice period?", "select", ["Less than 2 weeks", "More than 2 weeks"])).toBe("NEEDS_HUMAN");
    expect(value("What is your notice period?", "select", ["1 week", "2 weeks"])).toBe("2 weeks");
  });

  it("keeps the profile's links ahead of the ones saved on /setup", () => {
    const own = resumeDataSchema.parse({ ...resume, basics: { ...resume.basics, links: [{ label: "GitHub", url: "https://github.com/mine" }] } });
    expect(buildCandidateAnswers(own, {}, COMMON, SETUP).githubUrl).toBe("https://github.com/mine");
  });

  it("keeps these facts from the model and the classifier", () => {
    for (const label of ["Are you able to work weekends?", "How many years of experience do you have with Rust?", "Do you have a PMP certification?"]) {
      expect(isSetupFactQuestion(label)).toBe(true);
      expect(rulesRecognize({ label, kind: "radio", required: true })).toBe(true);
    }
    expect(isSetupFactQuestion("Why do you want to work here?")).toBe(false);
  });

  it("leaves an unlinked wording to the user", () => {
    const a = { ...answers, unlinked: new Set(["are you able to work weekends"]) };
    expect(value("Are you able to work weekends?", "radio", undefined, a)).toBe("NEEDS_HUMAN");
  });
});
