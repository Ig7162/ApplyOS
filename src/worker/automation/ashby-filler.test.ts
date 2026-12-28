import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "@/domain/candidate-answers";
import { mapCombinedRaceOption, type EeoAnswers } from "@/domain/eeo-mapping";
import { findPrepared, type PreparedAnswer } from "@/domain/prepared";
import { degreeLevelOption, visaTypeNoneOption } from "@/domain/form-field-mapping";
import { AshbyActor } from "./ashby/actions";
import { ashbyApplicationUrl, ashbyConfirmationShown, createAshbyFiller, planAshbyField, isAshbyUrl, readAshbyFields } from "./ashby-filler";
import {
  checkboxField,
  createFakeAshbyPage,
  entry,
  essay,
  h,
  locationField,
  radioField,
  resumeField,
  textField,
  yesNoField,
  type FakeAshbyOptions,
  type FakeEl,
} from "./fake-ashby-page";
import type { FileUpload, FillerContext, StepResult } from "./types";

const resumeData: ResumeData = {
  schemaVersion: 1,
  basics: {
    fullName: "Zelda Quimby",
    email: "zelda.q@example.test",
    phone: "910-555-0188",
    location: { city: "Wilmington", region: "NC", country: "US" },
    links: [
      { label: "LinkedIn", url: "https://linkedin.com/in/zq" },
      { label: "GitHub", url: "https://github.com/zq" },
    ],
  },
  work: [],
  education: [{ institution: "UNCW", degree: "B.S.", field: "Computer Science", endDate: "2026-12" }],
  skills: [],
  certifications: [],
  projects: [],
};
const common = {
  authorizedToWorkUS: true,
  needsSponsorshipNow: false,
  needsSponsorshipFuture: false,
  residenceState: null,
  referralSource: "LinkedIn",
  pronouns: "they/them",
  previouslyEmployedAtEmployer: null, inOfficeOk: null, is18OrOlder: null, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [], openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null, referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: false, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
};
const answers = buildCandidateAnswers(resumeData, { willingToRelocate: true }, common);
const resume: FileUpload = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 test") };
const eeo: EeoAnswers = { gender: "female", raceEthnicity: ["White"], hispanicLatino: false, veteranStatus: "protected veteran", disabilityStatus: "DECLINE" };

const PRONOUNS = ["He/Him", "She/Her", "They/Them", "Prefer not to say", "Not represented here"];
const VISAS = ["OPT", "H1B", "TN", "None", "Other"];
const DEGREES = ["Undergraduate/Bachelors", "Master's", "PhD", "MBA"];
const GENDERS = ["Male", "Female", "Decline to self-identify"];
const RACES = [
  "Hispanic or Latino",
  "White (Not Hispanic or Latino)",
  "Black or African American (Not Hispanic or Latino)",
  "Native Hawaiian or Other Pacific Islander (Not Hispanic or Latino)",
  "Asian (Not Hispanic or Latino)",
  "American Indian or Alaska Native (Not Hispanic or Latino)",
  "Two or More Races (Not Hispanic or Latino)",
  "Decline to self-identify",
];
const VETERAN = [
  "I identify as one or more of the classifications of protected veteran",
  "I am not a protected veteran",
  "I decline to self-identify",
];
const HEARD = ["LinkedIn", "Glassdoor", "Notion Blog", "Notion Employee", "Notion Website", "Billboard/Outdoor Ads", "Conference or Meetup"];
const PLACES = ["Wilmington, North Carolina, United States", "North, South Carolina, United States", "Wilmington, Delaware, United States"];

const AUTH = "Are you authorized to work lawfully in the United States?";
const OFFICE = "We work from our offices on Mondays, Tuesdays, and Thursdays";
const RELOCATE = "This role requires that you are willing to relocate to San Francisco";
const SPONSOR = "Will you now or at any time in the future require sponsorship";
const INTERNSHIPS = "How many prior internships have you had?";
const HEAR = "How did you hear about this opportunity? (select all that apply)";
const WHY = "Why do you want to work at Notion?";

const notion = (): FakeEl[] => [
  textField("Full Name", true, { id: "_systemfield_name" }),
  textField("Email", true, { id: "_systemfield_email", type: "email" }),
  resumeField(),
  textField("Phone", true, { type: "tel", id: "0b6f-uuid" }),
  locationField(),
  textField("LinkedIn", false),
  textField("Github Link", false),
  textField("School", true),
  textField("Graduation Date", true, { placeholder: "Pick date..." }),
  yesNoField(AUTH),
  yesNoField(OFFICE),
  yesNoField(RELOCATE),
  radioField("What are your pronouns?", PRONOUNS, false),
  radioField(SPONSOR, VISAS),
  radioField(INTERNSHIPS, ["0", "1", "2", "3+"]),
  radioField("Degree Type", DEGREES),
  checkboxField(HEAR, HEARD),
  checkboxField("What type of engineering role are you interested in?", ["Backend", "Frontend", "Full Stack"], true),
  essay(WHY, true),
  radioField("Gender", GENDERS, false),
  radioField("Race", RACES, false),
  radioField("Veteran Status", VETERAN, false),
];

const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 500, optionWaitMs: 300 };
const URL_ = "https://jobs.ashbyhq.com/notion/e32799d2-8ef8-4803-8189-c72514afa816";

type Human = Extract<StepResult, { kind: "NEEDS_HUMAN" }>;

async function run(
  over: { prepared?: PreparedAnswer[]; fields?: FakeEl[]; page?: FakeAshbyOptions; answers?: CandidateAnswers; eeo?: EeoAnswers | null; resume?: FileUpload | null } = {},
) {
  const fake = createFakeAshbyPage(over.fields ?? notion(), { suggestions: PLACES, ...over.page });
  const events: Array<Record<string, unknown>> = [];
  const ctx: FillerContext = {
    page: fake.page,
    jobUrl: URL_,
    signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda.q@example.test", answers: over.answers ?? answers, resume: over.resume === undefined ? resume : over.resume },
    eeo: over.eeo ?? null,
    log: (event, data) => void events.push({ event, ...data }),
    ...(over.prepared ? { prepared: (q) => findPrepared(q, over.prepared!) } : {}),
  };
  const gen = createAshbyFiller(fast).run(ctx);
  const humans: Human[] = [];
  // Stops at FINAL_REVIEW: that is where the automation's part ends.
  for (let r = await gen.next(); !r.done; r = await gen.next()) {
    if (r.value.kind !== "NEEDS_HUMAN") continue;
    humans.push(r.value);
    if (r.value.reason === "FINAL_REVIEW") break;
  }
  const value = (label: string) => fake.question(label).querySelector("input, textarea")?.value;
  const picked = (label: string) =>
    fake
      .question(label)
      .querySelectorAll("input")
      .filter((i) => i.checked)
      .map((i) => fake.question(label).querySelector(`label[for="${i.attrs.id}"]`)?.textContent);
  const pressed = (label: string) =>
    fake.question(label).querySelectorAll("button").filter((b) => b.attrs["aria-pressed"] === "true").map((b) => b.attrs["data-option"]);
  const outcome = (label: string) => events.find((e) => e.event === "ashby.field" && String(e.label).startsWith(label))?.outcome;
  return { fake, events, humans, gen, value, picked, pressed, outcome, reasons: humans.map((x) => x.reason) };
}

/** The invariant of the adapter: nothing that could submit is ever acted on. */
const expectNoSubmit = (actions: ReturnType<typeof createFakeAshbyPage>["actions"]) => {
  expect(actions.filter((a) => a.elType === "submit" || /submit|upload file/i.test(a.text))).toEqual([]);
  expect(actions.filter((a) => a.tag === "BUTTON").every((a) => a.elType === "button")).toBe(true);
};

describe("matches() and the application URL", () => {
  it.each([
    [URL_, true],
    [`${URL_}/application`, true],
    ["http://jobs.ashbyhq.com/notion/x", false],
    ["https://jobs.ashbyhq.com.evil.test/notion/x", false],
    ["https://api.ashbyhq.com/notion/x", false],
    ["not a url", false],
  ])("%s -> %s", (url, expected) => expect(isAshbyUrl(url)).toBe(expected));

  it("adds /application once and keeps the query", () => {
    expect(ashbyApplicationUrl(`${URL_}/`)).toBe(`${URL_}/application`);
    expect(ashbyApplicationUrl(`${URL_}/application`)).toBe(`${URL_}/application`);
    expect(ashbyApplicationUrl(`${URL_}?utm=1`)).toBe(`${URL_}/application?utm=1`);
  });
});

describe("Notion-like form", () => {
  it("fills what the profile answers and hands the rest over", async () => {
    const r = await run();
    expect(r.fake.visited).toEqual([`${URL_}/application`]);
    expect(r.reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(r.value("Full Name")).toBe("Zelda Quimby");
    expect(r.value("Email")).toBe("zelda.q@example.test");
    expect(r.value("Phone")).toBe("910-555-0188");
    expect(r.value("Current Location")).toBe(PLACES[0]);
    expect(r.value("LinkedIn")).toBe("https://linkedin.com/in/zq");
    expect(r.value("Github Link")).toBe("https://github.com/zq");
    expect(r.value("School")).toBe("UNCW");
    expect(r.value("Graduation Date")).toBe("");
    expect(r.value(WHY)).toBe("");
    expect(r.pressed(AUTH)).toEqual(["yes"]);
    expect(r.pressed(RELOCATE)).toEqual(["yes"]);
    expect(r.pressed(OFFICE)).toEqual([]);
    expect(r.picked("What are your pronouns?")).toEqual(["They/Them"]);
    expect(r.picked(SPONSOR)).toEqual(["None"]);
    expect(r.picked("Degree Type")).toEqual(["Undergraduate/Bachelors"]);
    expect(r.picked(HEAR)).toEqual(["LinkedIn"]);
    expect(r.picked(INTERNSHIPS)).toEqual([]);
    for (const q of ["Gender", "Race", "Veteran Status"]) expect(r.picked(q)).toEqual([]);
    expect(r.outcome("Resume")).toBe("RESUME_UPLOADED");
    for (const q of ["Graduation Date", OFFICE, INTERNSHIPS, "What type of engineering", WHY]) expect(r.outcome(q)).toBe("NEEDS_HUMAN_MAPPER");
    expect(r.events.find((e) => e.event === "ashby.needs_human_fields")?.count).toBe(5);
    expectNoSubmit(r.fake.actions);
  });

  it("uploads the resume with setInputFiles on the Resume entry's input only", async () => {
    const r = await run();
    expect(r.fake.actions.filter((a) => a.type === "setInputFiles")).toEqual([{ type: "setInputFiles", tag: "INPUT", elType: "file", text: "" }]);
    expect(r.fake.question("Resume").querySelector("input")?.files).toEqual([resume]);
    expect(r.fake.body.querySelector('[class*="autofill"] input')?.files).toEqual([]);
  });

  it("logs one line per field, labels capped, never a value", async () => {
    const r = await run({ eeo });
    expect(r.events.filter((e) => e.event === "ashby.field")).toHaveLength(22);
    expect(r.events.some((e) => e.event === "ashby.summary")).toBe(true);
    const logged = JSON.stringify(r.events);
    for (const secret of ["Zelda", "zelda.q", "910-555", "linkedin.com", "github.com", "female", "protected veteran"]) expect(logged).not.toContain(secret);
    expect(r.events.every((e) => String(e.label ?? "").length <= 90)).toBe(true);
  });

  it("UNKNOWN_FIELD resolves only once the human has answered, then SUBMITTED after their own submit", async () => {
    const r = await run();
    const [unknown, review] = r.humans;
    expect(await unknown?.isResolved(r.fake.page)).toBe(false);
    for (const q of ["Graduation Date", WHY]) {
      const box = r.fake.question(q).querySelector("input, textarea");
      if (box) box.value = "typed by hand";
    }
    for (const q of [INTERNSHIPS, "What type of engineering"]) {
      const first = r.fake.question(q).querySelector("input");
      if (first) first.checked = true;
    }
    r.fake.question(OFFICE).querySelector("button")?.setAttribute("aria-pressed", "true");
    expect(await unknown?.isResolved(r.fake.page)).toBe(true);
    expect(await review?.isResolved(r.fake.page)).toBe(false);
    r.fake.submit(); // the human
    expect(await review?.isResolved(r.fake.page)).toBe(true);
    expect((await r.gen.next()).value).toEqual({ kind: "SUBMITTED" });
  });

  it("job-description wording is not a confirmation while the form is up", async () => {
    const fake = createFakeAshbyPage([textField("Full Name", true)]);
    fake.body.append(h("p", {}, "Thank you for applying"));
    expect(await ashbyConfirmationShown(fake.page)).toBe(false);
  });
});

describe("EEO", () => {
  it("answers from consented EEO answers", async () => {
    const r = await run({ eeo });
    expect(r.picked("Gender")).toEqual(["Female"]);
    expect(r.picked("Race")).toEqual(["White (Not Hispanic or Latino)"]);
    expect(r.picked("Veteran Status")).toEqual([VETERAN[0]]);
  });

  it("uses the decline option for DECLINE", async () => {
    const r = await run({ eeo: { gender: "DECLINE", raceEthnicity: "DECLINE", hispanicLatino: "DECLINE", veteranStatus: "DECLINE", disabilityStatus: "DECLINE" } });
    expect(r.picked("Gender")).toEqual([GENDERS[2]]);
    expect(r.picked("Race")).toEqual([RACES[7]]);
    expect(r.picked("Veteran Status")).toEqual([VETERAN[2]]);
  });

  it("combined race/ethnicity list", () => {
    const pick = (over: Partial<EeoAnswers>) => mapCombinedRaceOption("Race", { ...eeo, ...over }, RACES);
    expect(pick({ hispanicLatino: true })).toBe(RACES[0]);
    expect(pick({ hispanicLatino: "DECLINE" })).toBeNull();
    expect(pick({ raceEthnicity: ["White", "Asian"] })).toBe(RACES[6]);
    expect(mapCombinedRaceOption("Race", eeo, ["White", "Asian"])).toBeUndefined();
  });
});

describe("choices", () => {
  it.each([
    ["Bachelor of Science", DEGREES[0]],
    ["BS", DEGREES[0]],
    ["M.S.", "Master's"],
    ["MBA", "MBA"],
    ["Ph.D.", "PhD"],
    ["Associate of Arts", null],
  ])("degree %s -> %s", (degree, expected) => expect(degreeLevelOption(degree, DEGREES)).toBe(expected));

  it("picks None only when no sponsorship is needed now and in the future", () => {
    expect(visaTypeNoneOption(SPONSOR, VISAS, answers)).toBe("None");
    expect(visaTypeNoneOption(SPONSOR, VISAS, { ...answers, requiresSponsorshipFuture: undefined })).toBeNull();
    expect(visaTypeNoneOption(SPONSOR, VISAS, { ...answers, requiresSponsorship: true })).toBeNull();
    expect(visaTypeNoneOption(SPONSOR, ["Yes", "No"], answers)).toBeUndefined();
  });

  it("leaves relocation to the human when the preference is unset", async () => {
    const r = await run({ answers: { ...answers, willingToRelocate: undefined } });
    expect(r.pressed(RELOCATE)).toEqual([]);
    expect(r.outcome(RELOCATE)).toBe("NEEDS_HUMAN_MAPPER");
  });

  it("skips the optional source question when nothing matches, never 'Other'", async () => {
    const r = await run({ fields: [checkboxField(HEAR, [...HEARD, "Other"])], answers: { ...answers, referralSource: "A friend" } });
    expect(r.picked(HEAR)).toEqual([]);
    expect(r.reasons).toEqual(["FINAL_REVIEW"]);
  });

  it("types a full graduation date as MM/DD/YYYY", async () => {
    const r = await run({ answers: { ...answers, educationEnd: "2026-12-15" } });
    expect(r.value("Graduation Date")).toBe("12/15/2026");
  });
});

describe("Yes/No buttons", () => {
  it("clicks only the matching button and verifies aria-pressed", async () => {
    const r = await run({ fields: [yesNoField(AUTH)], answers: { ...answers, authorizedToWorkInUS: false } });
    expect(r.pressed(AUTH)).toEqual(["no"]);
    expect(r.fake.actions).toEqual([{ type: "click", tag: "BUTTON", elType: "button", text: "No" }]);
  });

  it("a button that does not press goes to the human", async () => {
    const r = await run({ fields: [yesNoField(AUTH)], page: { deadButtons: true } });
    expect(r.outcome(AUTH)).toBe("DEGRADED:NOT_STUCK");
    expect(r.reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
  });

  it("refuses a submit-typed or untyped button", async () => {
    for (const attrs of [{ type: "submit" }, {} as Record<string, string>]) {
      const bad = yesNoField(AUTH);
      const yes = bad.querySelector('button[data-option="yes"]');
      if (yes) {
        delete yes.attrs.type;
        Object.assign(yes.attrs, attrs);
      }
      const fake = createFakeAshbyPage([bad]);
      const [field] = await readAshbyFields(fake.page, true);
      const actor = new AshbyActor(fake.page, fast);
      await expect(actor.answerYesNo(field?.selector ?? "", true)).rejects.toMatchObject({ code: "REFUSED" });
      expect(fake.actions).toEqual([]);
    }
  });
});

describe("location and resume failures", () => {
  it("goes to the human and leaves the box empty when no suggestion matches", async () => {
    const r = await run({ fields: [locationField()], page: { suggestions: PLACES.slice(1) } });
    expect(r.outcome("Current Location")).toBe("DEGRADED:NO_OPTION");
    expect(r.value("Current Location")).toBe("");
    expect(r.reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(r.fake.actions.some((a) => a.type === "click" && a.tag === "DIV")).toBe(false);
  });

  const TWINS = ["Washington, NC, USA", "Washington, NC, USA"];
  const pick = async (suggestions: (typed: string) => string[]) => {
    const fake = createFakeAshbyPage([locationField()], { suggestions });
    const [field] = await readAshbyFields(fake.page, true);
    await new AshbyActor(fake.page, fast).pickLocation(field?.selector ?? "", "Washington, North Carolina");
    return fake.actions;
  };
  const clicked = (actions: Awaited<ReturnType<typeof pick>>) => actions.filter((a) => a.type === "click" && a.tag === "DIV").map((a) => a.text);

  it("types the state code and picks one of two identical suggestions", async () => {
    const actions = await pick((q) => (q === "Washington, NC" ? TWINS : []));
    expect(clicked(actions)).toEqual(["Washington, NC, USA"]);
  });

  it("falls back to the city alone", async () => {
    const actions = await pick((q) => (q === "Washington" ? ["Washington, DC, USA", "Washington, NC, USA"] : []));
    expect(clicked(actions)).toEqual(["Washington, NC, USA"]);
  });

  it("accepts an upload shown only by file name", async () => {
    const r = await run({ fields: [resumeField()], page: { replaceFileInput: true } });
    expect(r.outcome("Resume")).toBe("RESUME_UPLOADED");
    expect(r.reasons).toEqual(["FINAL_REVIEW"]);
  });

  it("flags an upload that did not stick, and a missing resume", async () => {
    const lost = await run({ fields: [resumeField()], page: { uploadDoesNotStick: true } });
    expect(lost.outcome("Resume")).toBe("DEGRADED:NOT_STUCK");
    const none = await run({ fields: [resumeField()], resume: null });
    expect(none.outcome("Resume")).toBe("RESUME_MISSING");
    expect(none.reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expectNoSubmit(none.fake.actions);
  });
});

describe("acknowledgments", () => {
  const on = { ...answers, autoAcknowledge: true, autoESign: true, eSignatureName: "Zelda Quimby" };
  const base = { id: "a#1", selector: "#a", required: true, filled: false, eeoSection: false };

  it("ticks the demographic-data consent in the EEO section only under its own switch", () => {
    const consent = { ...base, label: "I consent to Acme processing my demographic survey responses", kind: "checkbox" as const, eeoSection: true };
    expect(planAshbyField(consent, on, null)).toEqual({ do: "human" });
    expect(planAshbyField(consent, { ...answers, autoDemographicConsent: true }, null)).toEqual({ do: "check", indexes: [0], ack: ["DEMOGRAPHIC_CONSENT"] });
  });

  it("answers checkbox, yes/no and date fields only when switched on", () => {
    const box = { ...base, label: "I acknowledge the privacy notice", kind: "checkbox" as const };
    const yesno = { ...base, label: "Do you consent to the processing of your personal data? I consent to the processing of my data", kind: "yesno" as const, options: ["Yes", "No"] };
    expect(planAshbyField(box, answers, null)).toEqual({ do: "human" });
    expect(planAshbyField(box, on, null)).toEqual({ do: "check", indexes: [0], ack: ["PRIVACY_NOTICE"] });
    expect(planAshbyField(yesno, on, null)).toEqual({ do: "yesno", yes: true, ack: ["DATA_CONSENT"] });
    const date = { ...base, label: "Date", kind: "date" as const };
    expect(planAshbyField(date, on, null, true)).toMatchObject({ do: "text" });
    expect(planAshbyField(date, answers, null, true)).toEqual({ do: "human" });
  });
});

describe("school combobox with a curated list", () => {
  const QUESTION = "What University do you currently attend?";
  const CURATED = ["Dartmouth College", "Northeastern University", "Other"];
  const school = (suggestions: string[]) => run({ fields: [locationField(QUESTION)], page: { suggestions, filterSuggestions: true } });

  it("picks Other after every search for the school came up empty", async () => {
    const r = await school(CURATED);
    expect(r.value(QUESTION)).toBe("Other");
    expect(r.outcome(QUESTION)).toBe("FILLED");
    expect(r.reasons).toEqual(["FINAL_REVIEW"]);
  });

  it("picks the real school when it is listed", async () => {
    const r = await school([...CURATED, "University of North Carolina Wilmington"]);
    expect(r.value(QUESTION)).toBe("University of North Carolina Wilmington");
  });

  it("leaves a near miss to the human instead of answering Other", async () => {
    const r = await school([...CURATED, "Wilmington University"]);
    expect(r.value(QUESTION)).toBe("");
    expect(r.outcome(QUESTION)).toBe("DEGRADED:NO_OPTION");
  });
});

describe("U.S. person as Yes/No buttons", () => {
  const PERSON =
    "This position requires access to export-controlled technical data. Are you a U.S. person, meaning a U.S. citizen, U.S. national, lawful permanent resident, refugee under 8 U.S.C. § 1157, or asylee under 8 U.S.C. § 1158?";

  it("presses Yes for a saved citizen", async () => {
    const r = await run({ fields: [yesNoField(PERSON)], answers: { ...answers, usCitizen: true } });
    expect(r.pressed(PERSON)).toEqual(["yes"]);
  });

  it("leaves it to the user otherwise", async () => {
    const r = await run({ fields: [yesNoField(PERSON)], answers: { ...answers, usCitizen: false } });
    expect(r.pressed(PERSON)).toEqual([]);
    expect(r.reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
  });
});

describe("a reopened (prepared) run", () => {
  const saved = (kind: PreparedAnswer["kind"], label: string, value: string, origin: PreparedAnswer["origin"] = "you"): PreparedAnswer => ({ labelKey: label.toLowerCase(), kind, values: [value], origin });

  it("replays an email and a phone answer into their inputs", async () => {
    const r = await run({ prepared: [saved("email", "Email", "other@example.test"), saved("tel", "Phone", "910-555-0100")] });
    expect(r.value("Email")).toBe("other@example.test");
    expect(r.value("Phone")).toBe("910-555-0100");
    expect(r.outcome("Email")).toBe("FILLED");
  });

  it("takes the candidate's own email from the profile over a copy the rules made", async () => {
    const r = await run({ prepared: [saved("email", "Email", "old@example.test", "rules")] });
    expect(r.value("Email")).toBe("zelda.q@example.test");
  });

  it("falls back to the rule's answer when a replayed value does not stick", async () => {
    const r = await run({ prepared: [saved("text", "Full Name", "Zed")], page: { rejects: (v) => v === "Zed" } });
    expect(r.value("Full Name")).toBe("Zelda Quimby");
    expect(r.outcome("Full Name")).toBe("FILLED");
  });
});

describe("done tapped before the form is sent", () => {
  it("asks for the final review again every time and touches nothing", async () => {
    const r = await run();
    const filled = r.fake.actions.length;
    for (let i = 0; i < 10; i++) {
      const next = await r.gen.next();
      expect(next.value).toMatchObject({ kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW" });
    }
    expect(r.fake.actions.length).toBe(filled);
  });
});

describe("a phone box with a texting consent under it", () => {
  const phone = (): FakeEl =>
    entry(
      "Phone",
      true,
      h("input", { type: "tel" }),
      h(
        "fieldset",
        {},
        h("legend", {}, "Do you consent to receive text messages about your application?"),
        h("div", {}, h("input", { type: "radio", id: "sms-y", name: "sms" }), h("label", { for: "sms-y" }, "Yes")),
        h("div", {}, h("input", { type: "radio", id: "sms-n", name: "sms" }), h("label", { for: "sms-n" }, "No")),
      ),
    );

  it("fills the number and leaves the consent to the saved texting answer", async () => {
    const r = await run({ fields: [textField("Full Name", true), phone(), resumeField()] });
    expect(r.value("Phone")).toBe("910-555-0188");
    const read = await readAshbyFields(r.fake.page, false);
    expect(read.map((f) => [f.kind, f.label])).toContainEqual(["radio", "Do you consent to receive text messages about your application?"]);
    expect(r.fake.actions.filter((a) => a.type === "check")).toEqual([]);
    expectNoSubmit(r.fake.actions);
  });
});

describe("a very long question", () => {
  it("is read with the rest of the form instead of failing the whole read", async () => {
    const long = `Tell us about something you have built. ${"Please be specific about your own part in it. ".repeat(20)}`.trim();
    const r = await run({ fields: [textField("Full Name", true), textField(long, false), resumeField()] });
    expect(r.value("Full Name")).not.toBe("");
    const read = await readAshbyFields(r.fake.page, false);
    expect(read.map((f) => f.label)).toContain(long);
  });
});

describe("a list combobox is not a place box", () => {
  const QUESTION = "How did you hear about us?";
  const heard = (suggestions: string[]) =>
    run({ fields: [locationField(QUESTION)], page: { suggestions, filterSuggestions: true }, answers: { ...answers, referralSource: "SimplifyJobs" } });

  it("takes the saved source's other spelling from the list", async () => {
    const r = await heard(["LinkedIn", "Job Board", "Other"]);
    expect(r.value(QUESTION)).toBe("Job Board");
    expect(r.outcome(QUESTION)).toBe("FILLED");
    expectNoSubmit(r.fake.actions);
  });

  it("leaves it when nothing on the list names it", async () => {
    const r = await heard(["LinkedIn", "Conference"]);
    expect(r.value(QUESTION)).toBe("");
    expect(r.outcome(QUESTION)).toBe("DEGRADED:NO_OPTION");
  });
});
