import { describe, expect, it } from "vitest";
import { ANSWERS, TODAY } from "@/worker/automation/practice-forms/candidate";
import type { CandidateAnswers } from "./candidate-answers";
import { mapAcknowledgment, mapField, rulesRecognize, type FieldDescriptor } from "./form-field-mapping";
import { plainWording } from "./plain-wordings";

/** Everyday wordings live forms used, answered for the made-up candidate. */
const now = new Date(TODAY);
const YN = ["Yes", "No"];
const ask = (label: string, kind: FieldDescriptor["kind"] = "text", options?: string[], a: CandidateAnswers = ANSWERS, help?: string) => {
  const f: FieldDescriptor = { key: "k", label, kind, required: true, ...(options ? { options } : {}), ...(help ? { help } : {}) };
  // Lever and Ashby ask for an acknowledgment first, then for an answer.
  const r = mapAcknowledgment(f, a, now) ?? mapField(f, a, null, now);
  return r.kind === "VALUE" ? r.value : null;
};

describe("basics", () => {
  it.each([
    ["Contact number", "+1 910-555-0188"],
    ["Best contact number", "+1 910-555-0188"],
    ["Undergraduate University", "University of North Carolina Wilmington"],
    ["Alma mater", "University of North Carolina Wilmington"],
    ["What did you study?", "Computer Science"],
    ["Discipline/Field of Study", "Computer Science"],
    ["What is your expected graduation semester?", "December 2026"],
    ["What year do you graduate?", "2026"],
    ["Grad date", "December 2026"],
    ["Where did you find this job posting?", "LinkedIn"],
    ["How were you made aware of this opening?", "LinkedIn"],
  ])("%s", (label, value) => {
    expect(ask(label)).toBe(value);
  });

  it("a question followed by how to use the list", () => {
    expect(ask("What is your major? Please choose the closest response.", "select", ["Biology", "Computer Science"])).toBe("Computer Science");
  });
  it("a school list without the saved school takes its 'not listed' choice, and only then", () => {
    const label = 'Which university are you currently attending or did you last attend? Please select "Other (School Not Listed)" if your school is not listed.';
    expect(ask(label, "select", ["Duke University", "Other (School Not Listed)"])).toBe("Other (School Not Listed)");
    expect(ask(label, "select", ["Duke University", "University of North Carolina - Wilmington", "Other (School Not Listed)"])).toBe("University of North Carolina - Wilmington");
  });
});

describe("citizenship, work authorization and clearance", () => {
  it.each([
    ["US Citizen?", YN, "Yes"],
    ["U.S. Citizenship", YN, "Yes"],
    ["This position requires U.S. citizenship. Are you a U.S. citizen?", YN, "Yes"],
    ["What is your citizenship status?", ["U.S. Citizen", "Permanent Resident", "Visa holder"], "U.S. Citizen"],
    ["EXPORT COMPLIANCE", ["I am currently a U.S. Person", "I am not a U.S. Person"], "I am currently a U.S. Person"],
    ["Work Authorization", YN, "Yes"],
    ["Can you legally work in the United States?", YN, "Yes"],
    ["Can you legally work in the U.S. without sponsorship?", YN, "Yes"],
    ["If hired, can you provide documentation proving your eligibility to work in the United States?", YN, "Yes"],
    ["Now or in the future will you need immigration assistance?", YN, "No"],
    ["Clearance Level", ["None", "Secret", "Top Secret"], "None"],
    ["What type of clearance do you have?", ["None", "Secret", "Top Secret"], "None"],
    ["Active clearance?", YN, "No"],
    ["Do you currently possess a DoD Secret clearance or higher?", YN, "No"],
  ])("%s", (label, options, value) => {
    expect(ask(label, "radio", options)).toBe(value);
  });

  it("an agreement-titled heading is never answered from its description, however harmless", () => {
    const help = "Are you legally authorized to work in the United States? Note: If hired, a Form I-9, Employment Eligibility Verification, must be completed at the start of employment.";
    expect(ask("Authorization", "radio", YN, ANSWERS, help)).toBeNull();
    expect(ask("Authorization", "radio", YN, ANSWERS, "By selecting Yes you authorize us to run a background check. Do you agree?")).toBeNull();
  });

  it("nothing is answered without a saved answer", () => {
    const blank: CandidateAnswers = { ...ANSWERS, usCitizen: undefined, citizenshipCountries: undefined, clearanceLevel: undefined, authorizedToWorkInUS: undefined };
    for (const label of ["US Citizen?", "Active clearance?", "Can you legally work in the United States?"]) expect(ask(label, "radio", YN, blank)).toBeNull();
  });
  it("someone who holds a clearance is never answered 'No'", () => {
    expect(ask("Active clearance?", "radio", YN, { ...ANSWERS, clearanceLevel: "secret" } as CandidateAnswers)).not.toBe("No");
  });
});

describe("wordings that only look alike stay the user's", () => {
  it.each([
    "Have you ever held a security clearance?",
    "Are you able to obtain a security clearance?",
    "Are you a US citizen and able to obtain a security clearance?",
    "Do you have dual citizenship?",
    "Are you not authorized to work in the United States?",
    "Are you a citizen of any country other than the United States?",
    "What is your reference's phone number?",
    "What is your manager's contact number?",
    "Which university would you recommend?",
    "What did you study last night?",
    "If you are not a U.S. citizen, what is your status?",
  ])("%s", (label) => {
    expect(plainWording(label, YN)).toBeNull();
  });

  it("a heading asked as a yes or no is not a list of statuses, a school or a date", () => {
    expect(plainWording("Major", YN)).toBeNull();
    expect(plainWording("Graduation date", YN)).toBeNull();
    expect(plainWording("Work Authorization", YN)).toBe("Are you legally authorized to work in the United States?");
    expect(plainWording("Work Authorization", ["US Citizen", "Visa"])).toBe("What is your current work authorization status?");
  });
  it("a wording the user unlinked is theirs", () => {
    expect(ask("US Citizen?", "radio", YN, { ...ANSWERS, unlinked: new Set(["us citizen"]) } as CandidateAnswers)).toBeNull();
  });
  it("a wording known here is never handed to the model to classify", () => {
    expect(rulesRecognize({ label: "Best contact number", kind: "text", required: true })).toBe(true);
  });
});

describe("other questions live forms left blank", () => {
  it("picks the 'would move' sentence only when the office is in another state, marked to check", () => {
    const label = "We want the person in this role to be local to NYC. Which option best describes your situation?";
    const options = ["I can reliably be in NYC.", "I am not currently in NYC, but I am willing to relocate.", "I am not currently in NYC, and I am not open to relocating."];
    const field: FieldDescriptor = { key: "k", label, kind: "radio", required: true, options };
    expect(mapField(field, ANSWERS, null, now)).toMatchObject({ kind: "VALUE", value: options[1], flag: "check" });
    expect(mapField(field, { ...ANSWERS, willingToRelocate: false }, null, now).kind).toBe("NEEDS_HUMAN");
    const home = { ...field, label: "Where are you based? This role is in Raleigh, NC.", options: ["I live nearby.", "I plan to relocate to Raleigh, NC.", "Neither."] };
    expect(mapField(home, ANSWERS, null, now).kind).toBe("NEEDS_HUMAN");
  });
  it("gives the next work day for a start date that has passed, never the old day", () => {
    expect(ask("How soon can you start?")).toBe("January 11, 2027");
    expect(ask("How soon can you start?", "text", undefined, { ...ANSWERS, earliestStartDate: "2026-06-01" })).toBe("December 28, 2026");
  });
  it("answers whether they have graduated, except in the month itself", () => {
    expect(ask("Have you graduated yet?", "radio", YN, { ...ANSWERS, educationEnd: "2026-05" })).toBe("Yes");
    expect(ask("Have you graduated yet?", "radio", YN, { ...ANSWERS, educationEnd: "2027-05" })).toBe("No");
    expect(ask("Have you graduated yet?", "radio", YN)).toBeNull();
  });
});
