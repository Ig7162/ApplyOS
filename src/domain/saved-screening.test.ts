import { describe, expect, it } from "vitest";
import { commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { aiBlockReason, buildAiContext, knownFacts } from "./ai-answer";
import { buildCandidateAnswers, type CandidateAnswers } from "./candidate-answers";
import { reportEntry } from "./fill-report";
import { isShortFactLabel, mapAcknowledgment, mapField, mapRankedCheckboxes, type FieldDescriptor } from "./form-field-mapping";
import { isLearnableQuestion } from "./learned-answers";
import { buildVerifyFields, HIDDEN_VALUE } from "./verify-form";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.com", phone: "+1 (910) 555-0100", location: { city: "Wilmington", region: "NC", country: "US" }, links: [{ label: "GitHub", url: "https://github.com/zq" }] },
  work: [{ company: "Ohanafy", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [{ institution: "UNCW", degree: "BS", gpa: "3.4", endDate: "2026-12" }],
  skills: [],
});
const common = commonAnswersSchema.parse({
  usCitizen: false, citizenshipCountries: ["Iceland"], heldH1B: false, nonCompete: false, futureOpportunities: true, noOutsideApplications: true,
});
const answers: CandidateAnswers = { ...buildCandidateAnswers(resume, { willingToRelocate: true }, common), appliedCompanyKeys: new Set(["stripe"]) };
const unset = buildCandidateAnswers(resume, {}, commonAnswersSchema.parse({}));

const f = (label: string, over: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ key: "k", label, kind: "select", required: true, options: ["Yes", "No"], ...over });
const got = (field: FieldDescriptor, a = answers) => {
  const r = mapField(field, a);
  return r.kind === "VALUE" ? r.value : r.kind;
};

const LISTED = "Due to legal and ethical restrictions, are you a citizen or national of Cuba, Iran, North Korea, Syria or the Crimea region?*";
const H1B = "Have you held H-1B status, or had an H-1B petition approved on your behalf?*";
const NONCOMPETE = "Are you subject to a non-competition agreement or other agreement that would restrict you?*";

describe("one-time saved screening answers", () => {
  it.each([
    ["Are you a US Citizen (required for security clearance)? *", "No"],
    [H1B, "No"],
    [NONCOMPETE, "No"],
    [LISTED, "No"],
    ["Would you like to be considered for future opportunities?", "Yes"],
    ["Have you previously applied to Twitch?*", "No"],
    ["Have you previously applied to Amazon or any of its subsidiaries?", "No"],
  ])("answers %s", (label, want) => {
    expect(got(f(label))).toBe(want);
    expect(got(f(label), unset)).toBe("NEEDS_HUMAN");
  });

  it("answers the citizenship country from the saved list", () => {
    const label = "In which country/region do you have citizenship?";
    expect(got(f(label, { options: ["Canada", "Iceland"] }))).toBe("Iceland");
    expect(got(f(label, { options: ["Canada"] }))).toBe("NEEDS_HUMAN");
    expect(got(f(label, { kind: "text" }))).toBe("Iceland");
    expect(got(f(label, { kind: "text" }), unset)).toBe("NEEDS_HUMAN");
  });

  it("leaves what does not follow directly to the user", () => {
    expect(got(f("Since obtaining your most recent citizenship, did you afterwards become a resident of another country?"))).toBe("NEEDS_HUMAN");
    expect(got(f(LISTED), { ...answers, citizenshipCountries: ["Iran"] })).toBe("NEEDS_HUMAN");
    expect(got(f("Are you a US citizen or permanent resident?"))).toBe("NEEDS_HUMAN");
    expect(got(f("Are you a US citizen or permanent resident?"), { ...answers, usCitizen: true })).toBe("Yes");
    expect(got(f("Are you a US citizen with an active security clearance?"), { ...answers, usCitizen: true })).toBe("NEEDS_HUMAN");
    expect(got(f("Have you previously applied to Stripe?"))).toBe("NEEDS_HUMAN");
    expect(got(f("Have you previously applied to Twitch?"), { ...answers, noOutsideApplications: undefined })).toBe("NEEDS_HUMAN");
  });

  it("ticks a talent-community box only on the opt-in", () => {
    const box = f("Stay Connected: I would like to receive status updates about future opportunities", { kind: "checkbox", options: undefined });
    expect(got(box)).toBe(true);
    expect(mapField(box, unset).kind).toBe("NEEDS_HUMAN");
    expect(mapField(box, { ...answers, futureOpportunities: false }).kind).toBe("NEEDS_HUMAN");
    expect(mapAcknowledgment(f("Send me marketing texts about future opportunities", { kind: "checkbox" }), answers)?.kind).not.toBe("VALUE");
  });

  it("picks None of the above on a restricted-country checklist", () => {
    const options = ["Cuba", "Iran", "None of the above"];
    expect(mapRankedCheckboxes({ label: LISTED, required: true, options }, answers) ?? mapAcknowledgment({ label: LISTED, kind: "checkboxes", required: true, options }, answers))
      .toEqual({ kind: "VALUE", value: ["None of the above"] });
  });

  it("never reaches the AI, a report value, the submit check or learned answers", () => {
    const context = JSON.stringify(buildAiContext({ resume, answers, common, job: { company: "Acme", title: "Engineer" } }).candidate);
    for (const secret of ["Iceland", "usCitizen", "citizenship", "H1B", "nonCompete", "futureOpportunities", "noOutside", "appliedCompany"]) expect(context).not.toContain(secret);
    for (const label of [H1B, NONCOMPETE, LISTED, "Are you a US Citizen?", "In which country/region do you have citizenship?"]) {
      expect(aiBlockReason({ label, kind: "select" }, knownFacts(answers))).not.toBeNull();
      expect(isLearnableQuestion({ label, kind: "select" })).toBe(false);
      const entry = reportEntry({ label, kind: "select", required: true, outcome: "FILLED", source: "saved_answer", value: "Iceland" });
      expect(entry.value).toBeUndefined();
      expect(buildVerifyFields([{ ...entry, value: "Iceland" }], [])[0]?.value).toBe(HIDDEN_VALUE);
    }
  });
});

describe("fields that should not need the user", () => {
  it("phone device type takes the mobile option, never the number", () => {
    for (const options of [["Home", "Mobile"], ["Landline", "Cell"], ["Home", "Mobile Phone"], ["Work Cell", "Personal Cell"]]) {
      expect(got(f("Phone Device Type *", { options }))).toBe(options[1]);
    }
  });

  it.each(["Are you currently a Twitch employee?*", "Are you a current employee with Amazon or any Amazon subsidiary?*", "Are you a current employee of Amazon or any of its subsidiaries (including Twitch)? *"])(
    "current employee: %s",
    (label) => expect(got(f(label))).toBe("No"),
  );

  it.each([
    [["Yes, I am open to relocation", "No, I'm not open to relocation"], "Yes, I am open to relocation"],
    [["Yes - willing to relocate", "No - not willing"], "Yes - willing to relocate"],
    [["I am willing to relocate", "I am not willing to relocate"], "I am willing to relocate"],
    [["Yes I currently live there", "Yes I will relocate", "No"], "Yes I will relocate"],
  ])("relocation options %j", (options, want) => {
    expect(got(f("Are you open to relocation? *", { options }))).toBe(want);
  });

  it("fills a required GitHub or portfolio link, also in a big box", () => {
    const label = "Bonus points for linking your Github or portfolio:✱";
    for (const kind of ["text", "textarea"] as const) expect(got(f(label, { kind }))).toBe("https://github.com/zq");
    expect(got(f(label, { kind: "text" }), { ...answers, githubUrl: undefined, portfolioUrl: "https://zq.dev" })).toBe("https://zq.dev");
    expect(isShortFactLabel("Describe a project on your GitHub you are proud of and share the link")).toBe(false);
  });

  it("types the saved GPA, and leaves a blank one to the user", () => {
    const label = "Please specify the overall average grade (GPA) for your last higher education degree (Bachelor's or Master's)✱";
    for (const kind of ["text", "textarea"] as const) expect(got(f(label, { kind }))).toBe("3.4");
    expect(got(f(label, { kind: "text" }), { ...answers, gpa: undefined })).toBe("NEEDS_HUMAN");
    expect(got(f("Major GPA", { kind: "text" }))).toBe("NEEDS_HUMAN");
  });
});

describe("Twitch form wordings", () => {
  const LATER = "Since obtaining your most recent citizenship, did you afterwards become a permanent resident in any other country/region?*";
  const EXPORT = "For the sole purpose of determining export licensing requirements, please provide your country of citizenship or legal permanent residence, whichever was obtained last.*";
  const FUTURE = "Would you like to be considered for future opportunities at Twitch when you apply?*";
  const APPLIED = "Have you previously applied to Twitch or any Twitch subsidiary?*";
  const ELIGIBLE = "If offered employment, would you be legally eligible to begin employment immediately?*";
  const countries = ["Canada", "Iceland"];

  it("answers later residency only once it is saved", () => {
    expect(got(f(LATER), { ...answers, residencyAfterCitizenship: false })).toBe("No");
    expect(got(f(LATER), { ...answers, residencyAfterCitizenship: true })).toBe("Yes");
    expect(got(f(LATER))).toBe("NEEDS_HUMAN");
  });

  it("gives the citizenship country for export licensing only when no residency followed", () => {
    const field = f(EXPORT, { options: countries });
    expect(got(field, { ...answers, residencyAfterCitizenship: false })).toBe("Iceland");
    expect(got(field, { ...answers, residencyAfterCitizenship: true })).toBe("NEEDS_HUMAN");
    expect(got(field)).toBe("NEEDS_HUMAN");
    expect(got(field, { ...answers, residencyAfterCitizenship: false, citizenshipCountries: ["Iceland", "Canada"] })).toBe("NEEDS_HUMAN");
  });

  it("answers future opportunities as a list or a combobox from the opt-in", () => {
    expect(got(f(FUTURE))).toBe("Yes");
    expect(got(f(FUTURE, { kind: "combobox", options: undefined }))).toBe("Yes");
    expect(got(f(FUTURE), unset)).toBe("NEEDS_HUMAN");
  });

  it("checks this user's own applications to the named company and the employer", () => {
    expect(got(f(APPLIED))).toBe("No");
    expect(got(f(APPLIED), { ...answers, appliedCompanyKeys: new Set(["twitch"]) })).toBe("NEEDS_HUMAN");
    expect(got(f("Have you previously applied to Amazon or any Amazon subsidiary?"), { ...answers, employerName: "Twitch", appliedCompanyKeys: new Set(["twitch"]) })).toBe("NEEDS_HUMAN");
    expect(got(f(APPLIED), unset)).toBe("NEEDS_HUMAN");
  });

  it("says eligible to begin immediately only with work authorization and no sponsorship", () => {
    const a = (needs: boolean | undefined) => ({ ...answers, authorizedToWorkInUS: true, requiresSponsorship: needs });
    expect(got(f(ELIGIBLE), a(false))).toBe("Yes");
    expect(got(f(ELIGIBLE), a(true))).toBe("NEEDS_HUMAN");
    expect(got(f(ELIGIBLE), a(undefined))).toBe("NEEDS_HUMAN");
  });

  it.each([
    [["Yes, I am open to relocating to the area", "No"], 0],
    [["I am not open to relocating", "I don't live there but I am willing to relocate"], 1],
    [["Yes", "No", "I already live in the area"], 0],
  ])("picks the willing relocation option of %j", (options, want) => {
    expect(got(f("Are you open to relocation?*", { options }))).toBe(options[want]);
  });
});
