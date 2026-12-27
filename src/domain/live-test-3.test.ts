import { describe, expect, it } from "vitest";
import { commonAnswersSchema, resumeDataSchema, setupFactsSchema } from "@/db/types";
import { ackCategories } from "./acknowledgments";
import { aiBlockReason } from "./ai-answer";
import { buildCandidateAnswers } from "./candidate-answers";
import { employerDetailAnswer, employerKey, isEmployerAddressLabel } from "./employer-details";
import { reportEntry } from "./fill-report";
import { mapField, type FieldDescriptor, type FieldKind } from "./form-field-mapping";
import { acceptEquivalent } from "./option-equivalence";
import { asksActiveClearance, requiredEducation } from "./posting-requirements";
import { finalQuestion } from "./preamble";
import { findPrepared, type PreparedAnswer } from "./prepared";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Sam Doe", email: "sam@example.com", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [{ company: "Acme, Inc.", title: "Intern", startDate: "2026-06", endDate: null }],
  education: [{ institution: "UNCW", degree: "BS", field: "Computer Science", endDate: "2099-12" }],
});
const KEY = employerKey({ company: "Acme", startDate: "2026-06" });
const facts = (more: Record<string, unknown> = {}) =>
  setupFactsSchema.parse({ overtime: true, weekends: true, holidays: true, relativeAtFinancialFirm: false, employers: [{ key: KEY, city: "Raleigh", state: "NC", addressLine1: "1 Example Way" }], ...more });
const answers = (more: Record<string, unknown> = {}, common: Record<string, unknown> = {}) =>
  buildCandidateAnswers(resume, {}, commonAnswersSchema.parse({ needsSponsorshipNow: false, needsSponsorshipFuture: false, ...common }), { facts: facts(more), private: { clearanceLevel: "none" }, grants: {} });
const map = (label: string, kind: FieldKind = "select", options: string[] = ["Yes", "No"], a = answers()) => {
  const f: FieldDescriptor = { key: "k", label, kind, required: true, ...(kind === "select" || kind === "radio" ? { options } : {}) };
  const r = mapField(f, a);
  return r.kind === "VALUE" ? r.value : r.kind;
};
const facting = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
const blocked = (label: string, kind: "text" | "select" = "select") => aiBlockReason({ label, kind }, facting);

const QUESTION =
  "Will you now or in the future require Pathward to sponsor you for an employment-based visa (e.g., H-1B, L-1, TN) or to participate as an employer in an employment-based work authorization program (e.g., STEM OPT)?*";
const PATHWARD =
  "Selecting 'Yes' to the question will result in your application being automatically screened out for this role. You may opt out of this automated processing or request information about how it was used with respect to you, including the logic, inputs, and outcome of the automated decision, by contacting privacy@pathward.com or (833) 898-0023. Pathward will not retaliate against you for exercising these rights. See our Applicant Privacy Notice for details. " +
  QUESTION;

describe("a legal preamble before one question", () => {
  it("answers the Pathward sponsorship question, now or in the future", () => {
    expect(map(PATHWARD)).toBe("No");
    expect(map(PATHWARD, "select", ["Yes", "No"], answers({}, { needsSponsorshipFuture: true }))).toBe("Yes");
    expect(blocked(PATHWARD)).not.toBeNull();
  });
  it.each([
    ["Answer 'No' if you need sponsorship. " + QUESTION],
    ["Please select Yes only when you do not need it. " + QUESTION],
    ["If not, the question below is reversed. " + QUESTION],
    ["You will be hired unless stated. " + QUESTION],
    ["By answering you agree to our arbitration agreement. " + QUESTION],
    ["I certify that everything here is true. " + QUESTION],
    ["Do you like us? " + QUESTION],
    ["This role is based in Canada. " + QUESTION],
  ])("leaves %s to the user", (label) => {
    expect(finalQuestion(label)).toBeNull();
  });
});

describe("how did you hear: the second choice", () => {
  const options = ["Career Fair", "Circa", "College/University", "Corporate Website", "Employee Referral", "Glassdoor", "Indeed", "LinkedIn", "Search Firm/Agency", "Unsolicited"];
  const hear = (second: string | null) => map("How did you hear about us?*", "select", options, answers({ referralSecondChoice: second }, { referralSource: "Job board" }));
  it("is used only when the saved source is not listed", () => {
    expect(hear(null)).toBe("NEEDS_HUMAN");
    expect(hear("Company website")).toBe("Corporate Website");
    expect(map("How did you hear about us?", "select", options, answers({ referralSecondChoice: "Company website" }, { referralSource: "LinkedIn" }))).toBe("LinkedIn");
  });
  it("never lets a model pick a site the user did not use", () => {
    const choice = { rule: "source", values: ["Job board"] };
    expect(acceptEquivalent(choice, "Indeed")).toBe(false);
    expect(acceptEquivalent(choice, "Online job boards / job site")).toBe(true);
  });
});

describe("past employers", () => {
  const job = () => answers().history?.work[0];
  it("finds the saved job by company and start date", () => {
    expect(job()?.details?.city).toBe("Raleigh");
    expect(employerDetailAnswer("Address Line 1* (Work Experience 1)", job()?.details)).toEqual({ value: "1 Example Way", alt: [] });
    expect(employerDetailAnswer("State (Work Experience 1)", job()?.details)).toEqual({ value: "North Carolina", alt: ["NC"] });
    expect(employerDetailAnswer("Country (Work Experience 1)", job()?.details)?.value).toBe("United States");
    expect(employerDetailAnswer("Zip Code (Work Experience 1)", job()?.details)).toBeUndefined();
    expect(employerDetailAnswer("Reason for Leaving (Work Experience 1)", job()?.details)).toBeUndefined();
    expect(employerDetailAnswer("County (Work Experience 1)", undefined)).toBeUndefined();
    expect(employerDetailAnswer("Company Name (Work Experience 1)", job()?.details)).toBeNull();
  });
  it("drops details of a job that is gone, masks addresses and keeps them from the model", () => {
    expect(answers({ employers: [{ key: "other|2020-01", city: "X" }] }).history?.work[0]?.details).toBeUndefined();
    expect(isEmployerAddressLabel("City (Work Experience 2)")).toBe(true);
    expect(reportEntry({ label: "City (Work Experience 2)", kind: "text", required: true, outcome: "FILLED", source: "saved_answer", value: "Raleigh" }).value).toBe("***");
    for (const l of ["City (Work Experience 1)", "Reason for Leaving (Work Experience 1)"]) expect(blocked(l, "text")).toBe("PERSONAL");
  });
});

describe("wordings from the live run", () => {
  it("fills Town and city-and-country from the profile", () => {
    expect(map("Town*", "text")).toBe("Wilmington");
    expect(map("Please provide your current City and Country. Include State/Province/Region where applicable.*", "text")).toBe("Wilmington, North Carolina, United States");
    expect(blocked("Town*", "text")).toBe("PERSONAL");
  });
  it("answers the graduation month and year, and a day only when the label says which", () => {
    const a = answers();
    expect(map("When do you graduate (or when did you graduate)? Month and year", "text", [], a)).toBe("December 2099");
    const base = "Please indicate your most recent or expected graduation year/date (for your bachelor’s, master’s, or PhD). - If you do not know the exact graduation date, please";
    expect(map(`${base} estimate. (Month)`, "select", ["November", "December"], a)).toBe("December");
    expect(map(`${base} estimate. (Year)`, "select", ["2098", "2099"], a)).toBe("2099");
    expect(map(`${base} estimate. (Day)`, "select", ["1", "15"], a)).toBe("NEEDS_HUMAN");
    expect(map(`${base} use the 1st. (Day)`, "select", ["1", "15"], a)).toBe("1");
    expect(blocked(`${base} estimate. (Day)`)).toBe("DATE");
  });
  it("uses the saved coding language", () => {
    const label = "If you were to join us for a technical interview, what is your preferred coding language when answering general coding questions? You may interview in any of the 7 coding language options listed below; explain nothing.";
    expect(map(label, "select", ["Java", "Python"], answers({}, { preferredCodingLanguage: "Python" }))).toBe("Python");
    expect(blocked(label)).toBe("NOT_ESTABLISHED");
  });
  it("treats limited processing wordings as the privacy permission", () => {
    expect(ackCategories({ label: "I have read the Important Privacy Information" })).toEqual(["PRIVACY_NOTICE"]);
    expect(ackCategories({ label: "(Required) Allow us to process your personal information. *" })).toEqual(["DATA_CONSENT"]);
    expect(ackCategories({ label: "Allow us to process your personal information and share it with partners" })).toEqual([]);
    expect(ackCategories({ label: "Allow us to process your personal information to consider you for other roles" })).not.toContain("DATA_CONSENT");
  });
  it("answers the financial-firm relative question only from the saved answer", () => {
    const label = "Is any member of your household or immediate family currently employed by a proprietary trading firm, hedge fund or brokerage firm?";
    expect(map(label)).toBe("No");
    expect(map(label, "select", ["Yes", "No"], answers({ relativeAtFinancialFirm: null }))).toBe("NEEDS_HUMAN");
    expect(blocked(label)).not.toBeNull();
  });
  it("says yes to a schedule only when every part is saved as yes", () => {
    const label = "This position may require occasional overtime, weekends, or holidays. Are you able to meet this scheduling requirement?*";
    expect(map(label)).toBe("Yes");
    expect(map(label, "select", ["Yes", "No"], answers({ holidays: null }))).toBe("NEEDS_HUMAN");
    expect(map(label, "select", ["Yes", "No"], answers({ weekends: false }))).toBe("NEEDS_HUMAN");
    expect(blocked(label)).not.toBeNull();
  });
  it("answers the minimum education question only from a finished degree and a stated level", () => {
    const label = "Do you meet the minimum education requirement listed for this role?*";
    expect(blocked(label)).toBe("NOT_ESTABLISHED");
    expect(requiredEducation("Minimum: Bachelor's degree in Computer Science or related field.", "Computer Science")).toBe("bachelor");
    expect(requiredEducation("Bachelor's degree in Accounting or related field", "Computer Science")).toBeUndefined();
    expect(requiredEducation("Currently pursuing a Bachelor's degree", "Computer Science")).toBeUndefined();
    const a = { ...answers(), requiredEducation: "bachelor" as const };
    expect(map(label, "select", ["Yes", "No"], a)).toBe("NEEDS_HUMAN");
    // A saved level a running degree contradicts is not used: finished only once its end month is over.
    const saved = { ...answers({ highestCompletedEducation: "bachelor" }), requiredEducation: "bachelor" as const };
    expect(map(label, "select", ["Yes", "No"], saved)).toBe("NEEDS_HUMAN");
    const finished = { ...saved, history: { work: [], education: resume.education.map((e) => ({ ...e, endDate: "2020-05" })) } };
    expect(map(label, "select", ["Yes", "No"], finished)).toBe("Yes");
  });
  it("keeps self-ratings with the user", () => {
    expect(blocked("Please rate your proficiency in Python on a scale of 1–10")).toBe("NOT_ESTABLISHED");
  });
  it("does not replay a model's answer to a question now kept from it", () => {
    const saved = (label: string, origin: "ai" | "you"): PreparedAnswer[] => [{ labelKey: label, kind: "select", values: ["Fluent"], origin }];
    const q = { label: "Written level (Languages 1)", kind: "select", options: ["Fluent"] };
    expect(findPrepared(q, saved("written level languages 1", "ai"))).toBeNull();
    expect(findPrepared(q, saved("written level languages 1", "you"))?.value).toBe("Fluent");
  });
  it("reads a held clearance, not one that can be obtained", () => {
    expect(asksActiveClearance("Requires an Active Top Secret clearance with SCI eligibility")).toBe(true);
    expect(asksActiveClearance("Ability to obtain a clearance is required")).toBe(false);
    expect(asksActiveClearance("No active clearance required")).toBe(false);
  });
});
