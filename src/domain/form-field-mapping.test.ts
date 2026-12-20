import { describe, expect, it } from "vitest";
import type { CandidateAnswers } from "./candidate-answers";
import { chooseComboboxOption, mapField, matchOption, matchYesNoOption, normalizeLabel, type FieldDescriptor } from "./form-field-mapping";

const answers: CandidateAnswers = {
  firstName: "Ada", lastName: "Lovelace", fullName: "Ada Lovelace", email: "ada@example.com", phone: "+1 910 555 0100",
  city: "Wilmington", region: "NC", country: "US", postalCode: "28401",
  linkedinUrl: "https://linkedin.com/in/ada", githubUrl: "https://github.com/ada", portfolioUrl: "https://ada.dev", websiteUrl: "https://ada.dev",
  currentCompany: "Ohanafy", currentTitle: "Software Engineer Intern", school: "UNC Wilmington", degree: "Bachelor of Science",
  authorizedToWorkInUS: true, requiresSponsorship: false, willingToRelocate: true, earliestStartDate: "2027-01-04", salaryMin: 80000,
};
const bare: CandidateAnswers = { fullName: "Ada", email: "ada@example.com" };

const f = (label: string, over: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ key: "k", label, kind: "text", required: true, ...over });
const value = (r: ReturnType<typeof mapField>) => (r.kind === "VALUE" ? r.value : r);

describe("normalizeLabel", () => {
  it("lowercases and strips asterisks and punctuation", () => {
    expect(normalizeLabel("First Name *")).toBe("first name");
    expect(normalizeLabel("Location (City)*")).toBe("location city");
    expect(normalizeLabel("Email (required)")).toBe("email");
    expect(normalizeLabel("Are you authorized to work in the U.S.?")).toBe("are you authorized to work in the u s");
  });
});

describe("mapField: identity and contact", () => {
  it.each([
    ["First Name", "Ada"], ["First name *", "Ada"], ["Legal First Name", "Ada"], ["Preferred Name", "Ada"], ["Preferred first name", "Ada"],
    ["Last Name", "Lovelace"], ["Surname", "Lovelace"], ["Family name", "Lovelace"],
    ["Full name", "Ada Lovelace"], ["Name", "Ada Lovelace"], ["Your name", "Ada Lovelace"],
    ["Email", "ada@example.com"], ["Email address *", "ada@example.com"], ["E-mail", "ada@example.com"],
    ["Phone", "+1 910 555 0100"], ["Mobile phone number", "+1 910 555 0100"],
    ["LinkedIn Profile", "https://linkedin.com/in/ada"], ["LinkedIn URL", "https://linkedin.com/in/ada"],
    ["GitHub", "https://github.com/ada"], ["Portfolio", "https://ada.dev"], ["Website", "https://ada.dev"], ["Personal website / portfolio", "https://ada.dev"],
    ["Current Company", "Ohanafy"], ["Current employer", "Ohanafy"], ["Most recent company", "Ohanafy"], ["Current job title", "Software Engineer Intern"],
    ["Location (City)", "Wilmington"], ["City", "Wilmington"], ["Postal code", "28401"], ["ZIP", "28401"], ["State", "NC"],
    ["School", "UNC Wilmington"], ["University", "UNC Wilmington"], ["Degree", "Bachelor of Science"],
  ])("%s", (label, expected) => {
    expect(value(mapField(f(label), answers))).toBe(expected);
  });

  it("a free-text location gets City, Region; an autocomplete is searched by city with the region as a hint", () => {
    expect(value(mapField(f("Location"), answers))).toBe("Wilmington, NC");
    expect(mapField(f("Location (City)", { kind: "combobox" }), answers)).toEqual({ kind: "VALUE", value: "Wilmington", hints: ["NC"] });
  });

  it("passes the phone through as stored and never reformats", () => {
    expect(value(mapField(f("Phone"), { ...answers, phone: "(910) 555-0100" }))).toBe("(910) 555-0100");
  });

  it("required with no stored value -> NEEDS_HUMAN, optional -> SKIP", () => {
    expect(mapField(f("Phone"), bare)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(mapField(f("Phone", { required: false }), bare)).toEqual({ kind: "SKIP" });
    expect(mapField(f("Last Name"), bare)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
  });
});

describe("mapField: screening questions", () => {
  const yn = { kind: "select" as const, options: ["Yes", "No"] };

  it("work authorization answers from preferences, and only for the US", () => {
    expect(value(mapField(f("Are you legally authorized to work in the United States?", yn), answers))).toBe("Yes");
    expect(value(mapField(f("Are you legally authorized to work in the U.S.?", yn), { ...answers, authorizedToWorkInUS: false }))).toBe("No");
    expect(mapField(f("Are you legally authorized to work in the United States?", yn), bare)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(mapField(f("Are you legally authorized to work in Canada?", yn), answers)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
  });

  it("sponsorship answers from the preference; unset, negated or combined questions go to a human", () => {
    expect(value(mapField(f("Will you now or in the future require sponsorship?", yn), answers))).toBe("No");
    expect(value(mapField(f("Will you require visa sponsorship?", yn), { ...answers, requiresSponsorship: true }))).toBe("Yes");
    expect(mapField(f("Will you now or in the future require sponsorship?", yn), bare).kind).toBe("NEEDS_HUMAN");
    expect(mapField(f("Are you able to work without sponsorship?", yn), answers).kind).toBe("NEEDS_HUMAN");
    expect(mapField(f("Are you authorized to work in the US and do you require sponsorship?", yn), answers).kind).toBe("NEEDS_HUMAN");
  });

  it("matches yes/no synonyms and long-form options, and never invents an option", () => {
    const longForm = { kind: "radio" as const, options: ["Yes, I will require sponsorship", "No, I will not require sponsorship"] };
    expect(value(mapField(f("Will you require sponsorship?", longForm), answers))).toBe("No, I will not require sponsorship");
    expect(mapField(f("Will you require sponsorship?", { kind: "select", options: ["Maybe", "Unsure"] }), answers)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_MATCHING_OPTION" });
    expect(mapField(f("Will you require sponsorship?", { kind: "select", options: ["Maybe"], required: false }), answers)).toEqual({ kind: "SKIP" });
    expect(mapField(f("Will you require sponsorship?", { kind: "select" }), answers)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_MATCHING_OPTION" });
  });

  it("a yes/no combobox gets the plain word to type", () => {
    expect(value(mapField(f("Are you legally authorized to work in the United States?", { kind: "combobox" }), answers))).toBe("Yes");
  });

  it("relocation, start date and salary are answered only when the matching preference is set", () => {
    expect(value(mapField(f("Are you willing to relocate?", yn), answers))).toBe("Yes");
    expect(mapField(f("Are you willing to relocate?", yn), bare).kind).toBe("NEEDS_HUMAN");
    expect(value(mapField(f("Earliest start date"), answers))).toBe("2027-01-04");
    expect(mapField(f("Earliest start date"), bare).kind).toBe("NEEDS_HUMAN");
    expect(value(mapField(f("Salary expectations"), answers))).toBe("80000");
    expect(mapField(f("Desired salary"), bare).kind).toBe("NEEDS_HUMAN");
    expect(mapField(f("Desired salary", { required: false }), bare)).toEqual({ kind: "SKIP" });
    expect(mapField(f("Desired salary", { kind: "select", options: ["$50k", "$80k"] }), answers).kind).toBe("NEEDS_HUMAN");
  });

  it("how did you hear: job board, else other, else website; none -> human; unknown options -> human", () => {
    const label = "How did you hear about this job?";
    expect(value(mapField(f(label, { kind: "select", options: ["LinkedIn", "Job Board", "Other"] }), answers))).toBe("Job Board");
    expect(value(mapField(f(label, { kind: "select", options: ["LinkedIn", "Other"] }), answers))).toBe("Other");
    expect(value(mapField(f(label, { kind: "select", options: ["LinkedIn", "Company website"] }), answers))).toBe("Company website");
    expect(mapField(f(label, { kind: "select", options: ["LinkedIn", "Referral"] }), answers)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(mapField(f(label, { kind: "combobox" }), answers).kind).toBe("NEEDS_HUMAN");
  });

  it("country picks the offered spelling of the United States", () => {
    expect(value(mapField(f("Country", { kind: "select", options: ["Canada", "United States of America"] }), answers))).toBe("United States of America");
    expect(mapField(f("Country", { kind: "select", options: ["Canada", "Mexico"] }), answers).kind).toBe("NEEDS_HUMAN");
  });
});

describe("mapField: things we never answer", () => {
  it("unknown required questions (essays) go to a human, unknown optional ones are skipped", () => {
    const q = "Why do you want to work at Acme?";
    expect(mapField(f(q, { kind: "textarea" }), answers)).toEqual({ kind: "NEEDS_HUMAN", reason: "UNKNOWN_QUESTION" });
    expect(mapField(f(q, { kind: "textarea", required: false }), answers)).toEqual({ kind: "SKIP" });
  });

  it.each(["Gender", "What is your race or ethnicity?", "Veteran Status", "Disability Status", "Are you Hispanic/Latino?", "Sexual orientation"])(
    "EEO question %s is left blank when optional and handed over when required",
    (label) => {
      expect(mapField(f(label, { required: false, kind: "select", options: ["Decline", "Yes"] }), answers)).toEqual({ kind: "SKIP" });
      expect(mapField(f(label, { kind: "select", options: ["Decline", "Yes"] }), answers)).toEqual({ kind: "NEEDS_HUMAN", reason: "EEO" });
    },
  );

  it("checkboxes (consents) are never ticked for the user", () => {
    expect(mapField(f("I acknowledge the privacy notice", { kind: "checkbox" }), answers).kind).toBe("NEEDS_HUMAN");
    expect(mapField(f("Subscribe to updates", { kind: "checkbox", required: false }), answers)).toEqual({ kind: "SKIP" });
  });

  it("files: the resume is mapped, cover letters and others are not invented", () => {
    expect(mapField(f("Resume/CV", { kind: "file" }), answers)).toEqual({ kind: "FILE", which: "resume" });
    expect(mapField(f("Cover Letter", { kind: "file", required: false }), answers)).toEqual({ kind: "SKIP" });
    expect(mapField(f("Cover Letter", { kind: "file" }), answers).kind).toBe("NEEDS_HUMAN");
  });
});

describe("option matching helpers", () => {
  it("matchYesNoOption needs exactly one fitting option", () => {
    expect(matchYesNoOption(["Yes", "No"], true)).toBe("Yes");
    expect(matchYesNoOption(["Yes", "No", "Y"], true)).toBeNull();
    expect(matchYesNoOption(["No preference", "Yes"], false)).toBeNull();
  });
  it("matchOption: exact, then unique whole-word containment, never a guess", () => {
    expect(matchOption(["Bachelor of Science", "Master of Science"], ["bachelor of science"])).toBe("Bachelor of Science");
    expect(matchOption(["Bachelor's Degree", "Master's Degree"], ["Bachelor"])).toBe("Bachelor's Degree");
    expect(matchOption(["Bachelor of Arts", "Bachelor of Science"], ["Bachelor"])).toBeNull();
    expect(matchOption(["United States", "Canada"], ["united"])).toBe("United States");
    expect(matchOption(["A Science", "B Science"], ["science"])).toBeNull();
  });
  it("chooseComboboxOption refuses ambiguous cities", () => {
    const menu = ["Wilmington, Delaware, United States", "Wilmington, North Carolina, United States"];
    expect(chooseComboboxOption(menu, "Wilmington", [])).toBeNull();
    expect(chooseComboboxOption(menu, "Wilmington", ["North Carolina"])).toBe(1);
    expect(chooseComboboxOption(menu, "Wilmington", ["NC"])).toBeNull();
    expect(chooseComboboxOption(["Yes", "No"], "yes")).toBe(0);
  });
});
