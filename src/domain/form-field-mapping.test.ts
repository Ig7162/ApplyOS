import { describe, expect, it } from "vitest";
import type { CandidateAnswers } from "./candidate-answers";
import { chooseComboboxOption, mapField, schoolCandidates, searchQueries, matchOption, matchYesNoOption, normalizeLabel, ruleNameFor, type FieldDescriptor } from "./form-field-mapping";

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
    ["Location (City)", "Wilmington, NC"], ["City", "Wilmington"], ["Postal code", "28401"], ["ZIP", "28401"], ["State", "NC"],
    ["School", "UNC Wilmington"], ["University", "UNC Wilmington"], ["Degree", "Bachelor's Degree"],
  ])("%s", (label, expected) => {
    expect(value(mapField(f(label), answers))).toBe(expected);
  });

  it("a free-text location gets City, Region; an autocomplete is searched by city with the region as a hint", () => {
    expect(value(mapField(f("Location"), answers))).toBe("Wilmington, NC");
    expect(mapField(f("Location (City)", { kind: "combobox" }), answers)).toEqual({ kind: "VALUE", value: "Wilmington, North Carolina" });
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
    expect(value(mapField(f("Earliest start date"), answers))).toBe("January 4, 2027");
    expect(mapField(f("Earliest start date"), bare).kind).toBe("NEEDS_HUMAN");
    expect(value(mapField(f("Salary expectations"), answers))).toBe("80000");
    expect(mapField(f("Desired salary"), bare).kind).toBe("NEEDS_HUMAN");
    expect(mapField(f("Desired salary", { required: false }), bare)).toEqual({ kind: "SKIP" });
    expect(mapField(f("Desired salary", { kind: "select", options: ["$50k", "$80k"] }), answers).kind).toBe("NEEDS_HUMAN");
  });

  it("how did you hear with nothing saved: only where ApplyOS found the job, never Other", () => {
    const label = "How did you hear about this job?";
    const sel = (options: string[]) => f(label, { kind: "select", options });
    const site = { ...answers, jobOrigin: "company_site" as const };
    const list = { ...answers, jobOrigin: "job_board" as const };
    expect(value(mapField(sel(["LinkedIn", "Company website", "Other"]), site))).toBe("Company website");
    expect(value(mapField(sel(["Company Job Board", "Online Job Board", "Other"]), list))).toBe("Online Job Board");
    expect(mapField(sel(["LinkedIn", "Other"]), site).kind).toBe("NEEDS_HUMAN");
    expect(mapField(sel(["Job Board", "Other"]), answers).kind).toBe("NEEDS_HUMAN");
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

describe("country, education and city rules", () => {
  const edu: CandidateAnswers = {
    ...answers,
    country: "U.S.", school: "University of North Carolina Wilmington", degree: "B.S.", educationField: "Computer Science",
    educationStart: "2023-08", educationEnd: "2026-12",
  };
  const combo = (label: string): FieldDescriptor => f(label, { kind: "combobox" });

  it("country: US spellings become United States; other countries pass through; contains match", () => {
    for (const c of ["US", "USA", "U.S.", "United States of America", "United States"]) {
      expect(mapField(combo("Country"), { ...bare, country: c })).toMatchObject({ kind: "VALUE", value: "United States", match: "contains" });
    }
    expect(mapField(combo("Country"), { ...bare, country: "Germany" })).toMatchObject({ kind: "VALUE", value: "Germany" });
    expect(mapField(combo("Country"), bare)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(chooseComboboxOption(["Canada +1", "United States Minor Outlying Islands +1", "United States +1"], "United States", [], "contains")).toBe(2);
    expect(chooseComboboxOption(["Canada +1", "United States Minor Outlying Islands +1"], "United States", [], "contains")).toBe(1);
  });

  it("education text and month fields", () => {
    expect(mapField(f("Start date month*", { kind: "combobox" }), edu)).toMatchObject({ value: "August" });
    expect(mapField(f("End date month*", { kind: "combobox" }), edu)).toMatchObject({ value: "December" });
    expect(mapField(f("Start date year*"), edu)).toMatchObject({ value: "2023" });
    expect(mapField(f("End date year*"), edu)).toMatchObject({ value: "2026" });
    expect(mapField(f("End date year*"), { ...edu, educationEnd: undefined })).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(mapField(combo("School*"), edu)).toMatchObject({ value: "University of North Carolina Wilmington" });
    // the availability question is still the availability question
    expect(mapField(f("Earliest start date"), edu)).toMatchObject({ value: "January 4, 2027" });
  });

  it.each([
    ["Bachelor of Science", "Bachelor's Degree"], ["B.S.", "Bachelor's Degree"], ["BA", "Bachelor's Degree"],
    ["Master of Arts", "Master's Degree"], ["MBA", "Master of Business Administration (M.B.A.)"], ["Master of Science", "Master's Degree"], ["M.S.", "Master's Degree"],
    ["Associate of Science", "Associate's Degree"], ["A.A.", "Associate's Degree"],
    ["PhD", "Doctor of Philosophy (Ph.D.)"], ["Doctor of Philosophy", "Doctor of Philosophy (Ph.D.)"],
  ])("degree %s -> %s", (degree, first) => {
    const r = mapField(combo("Degree*"), { ...edu, degree });
    expect(r).toMatchObject({ kind: "VALUE", value: first, match: "contains" });
    if (r.kind === "VALUE") expect(r.alt?.length).toBeGreaterThan(0);
  });

  it("unknown or missing degree/discipline -> needs the human", () => {
    expect(mapField(combo("Degree*"), { ...edu, degree: "Certificate" })).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(mapField(combo("Degree*"), { ...edu, degree: undefined })).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(mapField(combo("Discipline*"), { ...edu, educationField: undefined })).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
  });

  it("discipline uses the field, plus Computer Science for computing fields", () => {
    expect(mapField(combo("Discipline*"), edu)).toMatchObject({ value: "Computer Science", alt: ["Computer and Information Science", "Computer Sciences"] });
    const bio = mapField(combo("Discipline*"), { ...edu, educationField: "Biology" });
    expect(bio).toMatchObject({ value: "Biology" });
    expect(bio).not.toHaveProperty("alt");
  });

  it("Location (City) text input -> 'City, Region' with a suggestion to pick", () => {
    expect(mapField(f("Location (City)*"), edu)).toEqual({ kind: "VALUE", value: "Wilmington, NC", suggest: ["Wilmington"] });
    expect(mapField(f("Location (City)*"), { ...edu, region: undefined })).toEqual({ kind: "VALUE", value: "Wilmington", suggest: ["Wilmington"] });
  });

  it("EEO and unknown questions stay with the human", () => {
    expect(mapField(f("Gender"), edu)).toEqual({ kind: "NEEDS_HUMAN", reason: "EEO" });
    expect(mapField(f("Why us?"), edu)).toEqual({ kind: "NEEDS_HUMAN", reason: "UNKNOWN_QUESTION" });
  });
});

describe("chooseComboboxOption token overlap", () => {
  const unc = "University of North Carolina Wilmington";
  it("matches 'at' / 'of' variants of a school", () => {
    expect(chooseComboboxOption(["University of North Carolina at Charlotte", "University of North Carolina at Wilmington"], unc)).toBe(1);
    expect(chooseComboboxOption(["University of North Carolina at Wilmington"], unc)).toBe(0);
  });
  it("never picks a different school, a tie or a weak overlap", () => {
    expect(chooseComboboxOption(["University of North Carolina at Charlotte"], unc)).toBeNull();
    expect(chooseComboboxOption(["University of North Carolina at Wilmington", "The University of North Carolina Wilmington"], unc)).toBeNull();
    expect(chooseComboboxOption(["Wilmington College of Ohio"], unc)).toBeNull();
    expect(chooseComboboxOption(["Stanford University"], "University of the")).toBeNull();
    expect(chooseComboboxOption([], unc)).toBeNull();
  });
  it("is not used when hints are given", () => {
    expect(chooseComboboxOption(["University of North Carolina at Wilmington"], unc, ["NC"])).toBeNull();
  });
  it("contains mode finds 'Bachelor' in a long option only when unique", () => {
    expect(chooseComboboxOption(["Associate's Degree", "Bachelor's Degree"], "Bachelor", [], "contains")).toBe(1);
    // "Master" is the stem of "Master's Degree" only; the MBA option is a different program.
    expect(chooseComboboxOption(["Master's Degree", "Master of Business Administration"], "Master", [], "contains")).toBe(0);
    expect(chooseComboboxOption(["Bachelor's Degree"], "Bachelor", [], "exact")).toBe(0);
  });
});

describe("mapField: common application answers", () => {
  const combo = { kind: "combobox" as const };
  const sel = (options: string[]) => ({ kind: "select" as const, options });
  const common: CandidateAnswers = {
    ...bare,
    requiresSponsorship: false,
    requiresSponsorshipFuture: true,
    authorizedToWorkInUS: true,
    residenceState: "North Carolina",
    referralSource: "LinkedIn",
    pronouns: "he/him",
  };
  const NOW = "Do you require immigration sponsorship to work for Acme in the United States?";
  const FUTURE = "Will you require sponsorship at any point in the future to maintain authorization to work in the United States?";

  it("sponsorship now and future are separate, set and unset", () => {
    expect(value(mapField(f(NOW, combo), common))).toBe("No");
    expect(value(mapField(f(NOW, combo), { ...common, requiresSponsorship: true }))).toBe("Yes");
    expect(value(mapField(f(FUTURE, combo), common))).toBe("Yes");
    expect(value(mapField(f(FUTURE, combo), { ...common, requiresSponsorshipFuture: false }))).toBe("No");
    expect(mapField(f(NOW, combo), bare)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(mapField(f(FUTURE, combo), bare)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(mapField(f(FUTURE, combo), { ...common, requiresSponsorshipFuture: undefined })).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
  });

  it("'now or in the future' combines both; yes if either is yes", () => {
    const q = "Will you now or in the future require sponsorship?";
    expect(value(mapField(f(q, sel(["Yes", "No"])), common))).toBe("Yes");
    expect(value(mapField(f(q, sel(["Yes", "No"])), { ...common, requiresSponsorshipFuture: false }))).toBe("No");
  });

  it("authorized to work uses the saved value, unset -> human", () => {
    const q = "Are you legally authorized to work in the United States?";
    expect(value(mapField(f(q, combo), common))).toBe("Yes");
    expect(value(mapField(f(q, combo), { ...common, authorizedToWorkInUS: false }))).toBe("No");
    expect(mapField(f(q, combo), bare).kind).toBe("NEEDS_HUMAN");
  });

  it("state/province: full name with the abbreviation as alternate; unset -> human", () => {
    const q = "Which U.S. State or Canadian Province do you reside in?";
    expect(mapField(f(q, combo), common)).toEqual({ kind: "VALUE", value: "North Carolina", alt: ["NC"] });
    expect(value(mapField(f(q, sel(["Ohio", "NC"])), common))).toBe("NC");
    expect(value(mapField(f("What state do you live in?"), { ...common, residenceState: "ontario" }))).toBe("Ontario");
    expect(mapField(f(q, combo), bare)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
  });

  it("referral source: saved value, then synonyms in order, Other last; unset combobox -> human", () => {
    const q = "How did you first learn about Acme as an employer?";
    expect(mapField(f(q, combo), common)).toEqual({
      kind: "VALUE", value: "LinkedIn", alt: ["Job Board", "Online Job Board", "Job Posting Site", "Other"], match: "contains",
    });
    expect(mapField(f(q, combo), { ...common, referralSource: "Company website" })).toMatchObject({
      value: "Company website", alt: ["Careers Page", "Company Careers Page", "Careers Site", "Career Site", "Company Career Site", "Careers Website", "Corporate Website", "Company Careers Site", "Website", "Other"],
    });
    // select: the saved spelling wins over looser synonyms, even if a looser one is listed first
    expect(value(mapField(f(q, sel(["Other", "Job Board", "LinkedIn"])), common))).toBe("LinkedIn");
    expect(value(mapField(f(q, sel(["Other", "Job Board"])), common))).toBe("Job Board");
    expect(mapField(f(q, combo), bare).kind).toBe("NEEDS_HUMAN");
  });

  it("pronouns map to the offered option by contains/alt; unset -> human", () => {
    const q = "What are your pronouns?";
    expect(mapField(f(q, combo), common)).toEqual({ kind: "VALUE", value: "he/him", alt: ["He/Him/His", "He"], match: "contains" });
    expect(value(mapField(f(q, sel(["She/Her", "He/Him/His", "They/Them"])), common))).toBe("He/Him/His");
    expect(value(mapField(f(q, sel(["She/Her", "They/Them"])), { ...common, pronouns: "They/Them" }))).toBe("They/Them");
    expect(value(mapField(f(q), common))).toBe("he/him");
    expect(mapField(f(q, combo), bare)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
  });

  it("previous employment answers from the saved answer only; unset -> human", () => {
    const yes = { ...common, previouslyEmployedAtEmployer: true };
    const no = { ...common, previouslyEmployedAtEmployer: false };
    for (const q of [
      "Have you previously been employed at Acme?", "Have you ever worked for Acme before?", "Were you previously employed by Acme", "Are you a former employee of Acme?",
      "Have you formerly worked at Acme?", "Have you worked here before?",
    ]) {
      expect(mapField(f(q, sel(["Yes", "No"])), common).kind).toBe("NEEDS_HUMAN");
      expect(value(mapField(f(q, sel(["Yes", "No"])), yes))).toBe("Yes");
      expect(value(mapField(f(q, sel(["Yes", "No"])), no))).toBe("No");
    }
    expect(value(mapField(f("Previously employed at Acme?", { kind: "combobox" }), no))).toBe("No");
  });

  it("file fields: resume by id or label, never cover letter", () => {
    expect(mapField(f("resume", { kind: "file", key: "#resume" }), common)).toEqual({ kind: "FILE", which: "resume" });
    expect(mapField(f("Resume/CV*", { kind: "file", key: "#x" }), common)).toEqual({ kind: "FILE", which: "resume" });
    expect(mapField(f("Cover Letter", { kind: "file", key: "#cover_letter", required: false }), common)).toEqual({ kind: "SKIP" });
    expect(mapField(f("Resume and cover letter", { kind: "file", key: "#resume" }), common)).toEqual({ kind: "NEEDS_HUMAN", reason: "UNSUPPORTED_FIELD" });
  });

  it("EEO fields are never answered without consented answers", () => {
    for (const label of ["Gender", "Race", "Are you Hispanic/Latino?", "Veteran Status", "Disability Status"]) {
      expect(mapField(f(label, sel(["Yes", "No", "Decline"])), common)).toEqual({ kind: "NEEDS_HUMAN", reason: "EEO" });
    }
  });
});

describe("chooseComboboxOption with common answers", () => {
  it("picks pronouns and states from menus", () => {
    expect(chooseComboboxOption(["She/Her", "He/Him"], "He/Him", [], "contains")).toBe(1);
    expect(chooseComboboxOption(["North Carolina", "South Carolina"], "North Carolina")).toBe(0);
    expect(chooseComboboxOption(["North Carolina", "South Carolina"], "Carolina")).toBeNull();
  });
});

describe("searchQueries", () => {
  it("wanted, alternates, then shorter fallbacks, de-duplicated", () => {
    expect(searchQueries("University of North Carolina Wilmington")).toEqual(["University of North Carolina Wilmington", "Wilmington", "University"]);
    expect(searchQueries("Bachelors")).toEqual(["Bachelors", "Bachelor"]);
    expect(searchQueries("Bachelor of Science")).toEqual(["Bachelor of Science", "Bachelor", "Science"].filter((q) => q !== "Science"));
    expect(searchQueries("Master's Degree", ["Masters"])).toEqual(["Master's Degree", "Masters", "Master"]);
    expect(searchQueries("Wilmington, North Carolina")).toEqual(["Wilmington, North Carolina", "Wilmington", "North"].slice(0, 2));
    expect(searchQueries("Computer Science (Digital Arts concentration)")).toEqual(["Computer Science (Digital Arts concentration)", "Computer Science", "concentration", "Computer"]);
  });
  it("keeps alternates ahead of fallbacks", () => {
    expect(searchQueries("he/him", ["He/Him/His", "He"]).slice(0, 3)).toEqual(["he/him", "He/Him/His", "He"]);
  });
});

describe("chooseComboboxOption ignores case, apostrophes and dashes", () => {
  it("School with a dash, Degree with an apostrophe, pronouns by word start", () => {
    expect(chooseComboboxOption(["University of North Carolina - Wilmington", "Wilmington College"], "University of North Carolina Wilmington")).toBe(0);
    expect(chooseComboboxOption(["Associate's Degree", "Bachelor's Degree"], "Bachelors")).toBe(1);
    expect(chooseComboboxOption(["Associate's Degree", "Bachelor's Degree"], "Bachelor of Science")).toBe(1);
    expect(chooseComboboxOption(["She/her/hers", "He/him/his"], "he/him")).toBe(1);
    expect(chooseComboboxOption(["She/her/hers"], "he/him", [], "exact")).toBeNull();
  });
  it("Location picks the option starting with City, State", () => {
    expect(chooseComboboxOption(["Wilmington, Delaware, United States", "Wilmington, North Carolina, United States"], "Wilmington, North Carolina")).toBe(1);
  });
});

describe("mapField: discipline and city combobox", () => {
  it("strips a parenthetical concentration", () => {
    const r = mapField(f("Discipline*", { kind: "combobox" }), { ...answers, educationField: "Computer Science (Digital Arts concentration)" });
    expect(r).toMatchObject({ kind: "VALUE", value: "Computer Science" });
  });
});

describe("schoolCandidates (real Greenhouse school list)", () => {
  const real = ["University of North Carolina - Wilmington", "Wilmington College", "Wilmington University"];
  it.each(["UNC Wilmington", "UNCW", "University of North Carolina Wilmington", "University of North Carolina at Wilmington"])(
    "%s resolves to UNC - Wilmington via some candidate",
    (school) => {
      const picks = schoolCandidates(school).map((c) => chooseComboboxOption(real, c, [], "exact"));
      expect(picks.find((p) => p !== null)).toBe(0);
    },
  );
  it("keeps the saved name first and dedupes", () => {
    expect(schoolCandidates("NC State")).toEqual(["NC State", "North Carolina State University"]);
    expect(schoolCandidates("Duke University")).toEqual(["Duke University"]);
  });
});

describe("previously employed (real Affirm options)", () => {
  const opts = [
    "I have not previously been employed at Affirm",
    "I have been employed at Affirm as a full-time employee",
    "I have been employed at Affirm as a part-time employee",
    "I have been employed at Affirm as an intern",
    "I have been employed at Affirm as a contractor",
  ];
  it("'No' resolves to the negative sentence via an alt query", () => {
    const picks = ["No", "I have not", "have not previously", "never", "not previously"].map((q) =>
      chooseComboboxOption(opts.filter((o) => o.toLowerCase().includes(q.toLowerCase())), q, [], "contains"),
    );
    expect(picks.find((p) => p !== null)).toBe(0);
  });
});

describe("work authorization with a generic country phrase", () => {
  const f = (label: string): FieldDescriptor => ({ key: "#a", label, kind: "radio", required: true, options: ["Yes", "No"], filled: false } as FieldDescriptor);
  it.each([
    "Are you authorized to work in the country where the job is located?",
    "Are you legally authorized to work in the country for which you are applying?",
  ])("%s uses the US answer", (label) => {
    expect(mapField(f(label), { authorizedToWorkInUS: true } as CandidateAnswers).kind).not.toBe("NEEDS_HUMAN");
  });
  it("a named non-US country still goes to the human", () => {
    expect(mapField(f("Are you authorized to work in Canada?"), { authorizedToWorkInUS: true } as CandidateAnswers).kind).toBe("NEEDS_HUMAN");
  });
});

describe("salary rule never answers a comfort question", () => {
  const t = (label: string): FieldDescriptor => ({ key: "#s", label, kind: "textarea", required: true, filled: false } as FieldDescriptor);
  it("leaves 'comfortable with the compensation range' alone", () => {
    expect(mapField(t("Are you comfortable with the compensation range advertised on the role posting?"), { salaryMin: 90000 } as CandidateAnswers).kind).not.toBe("TEXT");
  });
});

describe("first and last name asked together", () => {
  const who = { ...answers, firstName: "Ada", lastName: "Lovelace", fullName: "Ada Lovelace" };
  const text = (label: string) => mapField({ key: "#n", label, kind: "text", required: true }, who);

  it.each(["First & Last Name", "First and Last Name", "Preferred First & Last Name*", "First/Last Name", "Preferred first and last name"])(
    "answers the full name for %s",
    (label) => expect(text(label)).toEqual({ kind: "VALUE", value: "Ada Lovelace" }),
  );

  it("leaves the single-name questions alone", () => {
    expect(text("Preferred First Name")).toEqual({ kind: "VALUE", value: "Ada" });
    expect(text("Last Name")).toEqual({ kind: "VALUE", value: "Lovelace" });
  });
});

describe("a school list without the saved school", () => {
  const who = { ...answers, school: "UNC Wilmington" };
  const curated = ["Dartmouth College", "Northeastern University", "Georgia Institute of Technology", "Other"];
  const radio = (options: string[], label = "What University do you currently attend?") =>
    mapField({ key: "#s", label, kind: "radio", required: true, options }, who);

  it("chooses Other", () => {
    expect(radio(curated)).toEqual({ kind: "VALUE", value: "Other" });
    expect(radio(["Dartmouth College", "My school is not listed"])).toEqual({ kind: "VALUE", value: "My school is not listed" });
  });

  it("prefers the real school, and never chooses Other over a near miss", () => {
    expect(radio([...curated, "University of North Carolina Wilmington"])).toEqual({ kind: "VALUE", value: "University of North Carolina Wilmington" });
    expect(radio([...curated, "UNCW"])).toEqual({ kind: "VALUE", value: "UNCW" });
    expect(radio([...curated, "Wilmington University"]).kind).toBe("NEEDS_HUMAN");
  });

  it("is only for the school rule", () => {
    expect(radio(["Master's Degree", "Other"], "Degree").kind).toBe("NEEDS_HUMAN");
  });

  it("adds Other as the last target and the last search of a combobox", () => {
    const r = mapField({ key: "#s", label: "School", kind: "combobox", required: true }, who);
    if (r.kind !== "VALUE" || typeof r.value !== "string") throw new Error("expected a value");
    const targets = [r.value, ...(r.alt ?? [])];
    const queries = searchQueries(r.value, r.alt);
    expect(queries.slice(-2)).toEqual(["Other", "Not listed"]);
    const list = ["Other", "University of North Carolina Wilmington"];
    const pick = (texts: string[]) => targets.map((t) => chooseComboboxOption(texts, t)).find((i) => i !== null);
    expect(pick(list)).toBe(1);
    expect(pick(curated)).toBe(3);
  });
});

describe("one preferred office", () => {
  const who = { ...answers, locationPreferences: ["Raleigh, NC", "New York, NY"], openToAnyLocation: true };
  const radio = (label: string, options: string[], a = who) => mapField({ key: "#o", label, kind: "radio", required: true, options }, a);
  const sierra = "Which Sierra office would you prefer to work from?";
  const offices = ["San Francisco office", "New York office", "No preference"];

  it("picks the first saved city on offer", () => {
    expect(radio(sierra, offices)).toEqual({ kind: "VALUE", value: "New York office" });
    expect(radio("Which one of the following IXL office locations would you prefer?", ["San Mateo, CA", "Raleigh, NC"])).toEqual({
      kind: "VALUE",
      value: "Raleigh, NC",
    });
  });

  it("takes No preference only when open to any office, else leaves it", () => {
    const elsewhere = { ...who, locationPreferences: ["Austin, TX"] };
    expect(radio(sierra, offices, elsewhere)).toEqual({ kind: "VALUE", value: "No preference" });
    expect(radio(sierra, offices, { ...elsewhere, openToAnyLocation: false }).kind).toBe("NEEDS_HUMAN");
    expect(radio(sierra, offices.slice(0, 2), elsewhere).kind).toBe("NEEDS_HUMAN");
  });
});

describe("18 or older, worded the other way round", () => {
  const answers: CandidateAnswers = { ...bare, is18OrOlder: true };
  const ask = (label: string) => mapField({ key: "a", label, kind: "radio", required: true, options: ["Yes", "No"] }, answers);

  it("answers by rule, so it is not one to check", () => {
    for (const label of ["Are you over the age of 18?", "Are you over 18?", "Are you above eighteen years of age?", "Are you of the age of 18?"]) {
      expect(ruleNameFor({ label, kind: "radio", required: true }), label).toBe("ageEighteen");
      expect(ask(label), label).toMatchObject({ kind: "VALUE" });
    }
  });

  it("leaves reversed wordings and other people alone", () => {
    for (const label of ["Are you under the age of 18?", "Have you worked over 18 months in sales?", "Do any children in your household who are over 18 work here?"]) {
      expect(ruleNameFor({ label, kind: "radio", required: true }), label).not.toBe("ageEighteen");
    }
  });
});
