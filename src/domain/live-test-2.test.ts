/** Wordings from a live test of ten real jobs: each one here is quoted from a form. */
import { describe, expect, it } from "vitest";
import { commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { aiBlockReason } from "./ai-answer";
import { buildCandidateAnswers, type CandidateAnswers, type SetupInput } from "./candidate-answers";
import { reportEntry } from "./fill-report";
import { mapAcknowledgment, mapField, ruleChoice, type FieldDescriptor, type FieldKind } from "./form-field-mapping";
import { homeAddressPart, isHomeAddressLabel } from "./home-address";
import { isLearnableQuestion } from "./learned-answers";
import { isAboutAnotherParty } from "./other-party";
import { classifyScreeningQuestion } from "./saved-screening";
import { emptyParkReason, statusLine } from "./stop-reason";
import { buildVerifyFields } from "./verify-form";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Sam Doe", email: "sam@example.com", phone: "910-555-0100", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28401" }, links: [] },
  work: [{ company: "Initech", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [{ institution: "State University", degree: "Bachelor of Science", field: "Computer Science", startDate: "2022-08", endDate: "2026-12" }],
});
const SETUP: SetupInput = { facts: {} as SetupInput["facts"], private: { clearanceLevel: null, addressLine1: "12 Test Street", addressLine2: "Apt 4", county: "New Hanover" }, grants: {} };
const COMMON = commonAnswersSchema.parse({ usCitizen: true });
const answers: CandidateAnswers = { ...buildCandidateAnswers(resume, { salaryExpectation: { min: 90000, currency: "USD" } }, COMMON, SETUP), employerName: "Pathward" };

const map = (label: string, kind: FieldKind = "text", required = false, extra: Partial<FieldDescriptor> = {}, a = answers) => {
  const r = mapField({ key: "k", label, kind, required, ...extra }, a);
  return r.kind === "VALUE" ? r.value : r.kind;
};
const OWN = ["Sam Doe", "Sam", "Doe", "sam@example.com", "910-555-0100", "Wilmington", "NC", "28401", "12 Test Street", "United States", "Initech", "Software Engineer Intern"];

describe("another person's or an organisation's details", () => {
  it.each([
    "If you were referred by a current employee, please provide their first and last name.",
    "If you were referred by a current Built employee please list their first and last name.",
    "Referrer's email",
    "Referral name",
    "Name of the employee who referred you",
    "Employee who referred you (first and last name)",
    "Who referred you? Please give their full name",
    "Manager's name",
    "Current supervisor phone number",
    "Name of your most recent manager",
    "Hiring manager email",
    "Recruiter name",
    "Reference 1 - Email",
    "Professional reference phone",
    "Emergency contact name",
    "Emergency Contact Phone Number",
    "Spouse's first name",
    "Relative's last name",
    "Parent/Guardian email address",
    "Contact person phone",
    "Company Phone Number",
    "Employer Address",
    "Employer's city",
    "School Phone Number",
    "School email address",
    "Phone number of your previous employer",
    "Company Website",
  ])("%s", (label) => {
    expect(isAboutAnotherParty(label)).toBe(true);
    expect(map(label)).toBe("SKIP");
    expect(map(label, "text", true)).toBe("NEEDS_HUMAN");
    expect(OWN).not.toContain(map(label));
  });

  it.each([
    ["First and last name", "Sam Doe"],
    ["First Name", "Sam"],
    ["Preferred name (please provide legal name in sections above if different)", "Sam"],
    ["Email", "sam@example.com"],
    ["Email (please do not use your school email)", "sam@example.com"],
    ["Phone", "910-555-0100"],
    ["City", "Wilmington"],
    ["Zip Code", "28401"],
    ["Current company", "Initech"],
    ["School", "State University"],
    ["What name would you like to be referred to as? (preferred name)", "Sam"],
  ])("the candidate's own %s still fills", (label, expected) => {
    expect(map(label)).toBe(expected);
  });

  it("never gives an entry in a history section the candidate's home or contact details", () => {
    for (const label of ["Country", "City", "State", "Zip Code", "Phone", "Address"]) {
      expect(map(label, "text", false, { section: "Work History" })).toBe("SKIP");
      expect(map(label, "text", true, { section: "Employment History" })).toBe("NEEDS_HUMAN");
    }
    expect(map("City", "text", false, { section: "Contact Information" })).toBe("Wilmington");
    expect(map("School", "text", false, { section: "Education" })).toBe("State University");
  });
});

describe("street address and county", () => {
  it.each(["Address *", "Address*", "Address Line 1", "Street address", "Home Address", "Mailing address (required)"])("%s", (label) => {
    expect(map(label, "text", true)).toBe("12 Test Street");
  });
  it("fills line 2 and county, matching a county list", () => {
    expect(map("Address Line 2 (optional)")).toBe("Apt 4");
    expect(map("County")).toBe("New Hanover");
    expect(map("County *", "select", true, { options: ["Wake County", "New Hanover County"] })).toBe("New Hanover County");
    expect(homeAddressPart("Apt/Suite")).toBe("addressLine2");
  });
  it("wants the candidate's city in an address suggestion", () => {
    expect(mapField({ key: "k", label: "Address", kind: "combobox", required: true }, answers)).toMatchObject({ value: "12 Test Street", hints: ["Wilmington"] });
  });
  it("leaves it to the user when unsaved, and leaves other addresses alone", () => {
    expect(map("Address *", "text", true, {}, buildCandidateAnswers(resume, {}))).toBe("NEEDS_HUMAN");
    expect(map("Email Address")).toBe("sam@example.com");
    expect(isHomeAddressLabel("Website address")).toBe(false);
    expect(map("Reference address", "text", true)).toBe("NEEDS_HUMAN");
  });
  it("is masked in reports, hidden from the verifier and the model, and never learned", () => {
    for (const label of ["Address Line 1", "County", "Address *"]) {
      const entry = reportEntry({ label, kind: "text", required: true, outcome: "FILLED", source: "profile", value: "12 Test Street" });
      expect(entry.value).toBe("***");
      expect(buildVerifyFields([entry], [])).toEqual([{ label, value: "[filled]" }]);
      expect(aiBlockReason({ label, kind: "text" }, { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true })).toBe("PERSONAL");
      expect(isLearnableQuestion({ label, kind: "text" })).toBe(false);
    }
  });
});

const US_PERSON_A = "Are you a U.S. Person, defined as a U.S. Citizen, a lawful permament resident, or a protected individual under 8 U.S.C. 1324b(a)(3).?";
const US_PERSON_B =
  "This position requires access to export-controlled technical data. Are you a U.S. person, meaning a U.S. citizen, U.S. national, lawful permanent resident, refugee under 8 U.S.C. § 1157, or asylee under 8 U.S.C. § 1158?";

describe("U.S. person", () => {
  const options = ["Yes", "No"];
  it.each([US_PERSON_A, US_PERSON_B])("a saved citizen is one: %s", (label) => {
    expect(classifyScreeningQuestion(label)).toEqual({ topic: "usCitizen", combined: true });
    for (const kind of ["radio", "select"] as const) expect(map(label, kind, true, { options })).toBe("Yes");
    // Ashby's yes/no buttons are asked as a radio.
    expect(mapAcknowledgment({ label, kind: "radio", required: true, options }, answers)).toMatchObject({ kind: "VALUE", value: "Yes" });
  });
  it.each([US_PERSON_A, US_PERSON_B])("anyone else answers: %s", (label) => {
    for (const usCitizen of [false, null]) {
      const a = buildCandidateAnswers(resume, {}, commonAnswersSchema.parse({ usCitizen }));
      expect(map(label, "radio", true, { options }, a)).toBe("NEEDS_HUMAN");
    }
    expect(ruleChoice({ key: "k", label, kind: "radio", required: true, options }, answers)).toBeNull();
  });
  it.each([
    "Are you a U.S. person, meaning a U.S. citizen or permanent resident, and able to obtain a security clearance?",
    "This role requires that you be able to obtain a clearance. Are you a U.S. person, meaning a U.S. citizen?",
    "Are you a U.S. person, meaning a U.S. citizen, or will you require sponsorship?",
    "Are you not a U.S. person, meaning a U.S. citizen or lawful permanent resident?",
    "Are you a U.S. person (not a U.S. citizen or green card holder)?",
    "Are you a U.S. person and do you have an active license, as a U.S. citizen?",
    "Please confirm you are a foreign person rather than a U.S. citizen.",
  ])("human: %s", (label) => {
    expect(map(label, "radio", true, { options })).toBe("NEEDS_HUMAN");
  });
});

describe("desired pay", () => {
  it.each(["Desired Pay *", "Desired salary", "Pay expectations", "Expected pay", "Pay requirements", "What are your salary requirements?"])("%s", (label) => {
    expect(map(label, "text", true)).toBe("90000");
  });
  it.each(["Salary history", "What is your current salary?", "Previous pay", "Most recent desired salary history"])("never for %s", (label) => {
    expect(map(label, "text", true)).toBe("NEEDS_HUMAN");
  });
});

describe("worked there before", () => {
  const options = ["Yes", "No"];
  const ask = (label: string, a = answers) => map(label, "radio", true, { options }, a);
  it.each(["Have you worked with us before? (required)", "Are you a current or previous Pathward employee? *", "Have you ever worked at Zotec?"])("No from the history: %s", (label) => {
    expect(ask(label)).toBe("No");
  });
  it("is the user's when a saved job could be that company", () => {
    const at = { ...answers, employerName: "Initech" };
    expect(ask("Have you worked with us before? (required)", at)).toBe("NEEDS_HUMAN");
    expect(ask("Are you a current or previous Initech employee? *", at)).toBe("NEEDS_HUMAN");
    expect(ask("Have you ever worked at Initech?", { ...at, previouslyEmployedAtEmployer: false })).toBe("NEEDS_HUMAN");
  });
  it("needs a history and a company to say No", () => {
    expect(ask("Have you worked with us before?", { ...answers, employerName: undefined })).toBe("NEEDS_HUMAN");
    expect(ask("Are you a current or previous Pathward employee?", { ...answers, history: undefined })).toBe("NEEDS_HUMAN");
  });
});

describe("a parked application with nothing filled", () => {
  const line = (reason: Parameters<typeof emptyParkReason>[0]["reason"], needs = 0, filled = 0) =>
    statusLine({ status: "FAILED", reason: null, failureCode: "PREPARED", needsYou: needs, parked: { reason, filled, needs } }).text;
  it("says why", () => {
    expect(line("UNKNOWN_FIELD")).toBe("Couldn't read the form");
    expect(line("UNKNOWN_FIELD", 2)).toBe("Couldn't finish the first page");
    expect(line("WORKDAY_ACCOUNT")).toBe("Needs an account");
    expect(line("LOGIN_REQUIRED")).toBe("Needs you to sign in");
  });
  it("keeps the ready wording when the form was filled", () => {
    expect(line("FINAL_REVIEW", 0, 9)).toBe("Prepared · ready to finish");
    expect(line("UNKNOWN_FIELD", 2, 9)).toBe("Prepared · 2 questions left");
  });
});
