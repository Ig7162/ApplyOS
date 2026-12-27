import { describe, expect, it } from "vitest";
import type { CommonAnswers, ResumeData } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { EeoAnswers } from "@/domain/eeo-mapping";
import { createFakeLeverPage, HIDDEN, HOSTILE_BUTTONS, LOCATION, type FakeLeverOptions, type LeverFieldSpec } from "./fake-lever-page";
import { createLeverFiller, isLeverUrl, planLeverField, leverApplyUrl, leverConfirmationShown } from "./lever-filler";
import { LeverActor } from "./lever/actions";
import { enumerateLeverFields } from "./lever/enumerate";
import { findPrepared } from "@/domain/prepared";
import { locationQueries, matchLocations } from "@/domain/location-suggestions";
import type { FileUpload, FillerContext, StepResult } from "./types";

type Human = Extract<StepResult, { kind: "NEEDS_HUMAN" }>;

const resumeData: ResumeData = {
  schemaVersion: 1,
  basics: {
    fullName: "Zelda Quimby", email: "zelda.q@example.test", phone: "910-555-0188",
    location: { city: "Wilmington", region: "NC", country: "US" },
    links: [{ label: "LinkedIn", url: "https://linkedin.com/in/zq" }, { label: "GitHub", url: "https://github.com/zq" }],
  },
  work: [{ company: "Acme Widgets", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [{ institution: "UNCW", degree: "Bachelor of Science", field: "Computer Science", endDate: "2026-12" }],
  skills: [], certifications: [], projects: [],
};
const common: CommonAnswers = {
  authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false,
  residenceState: null, referralSource: "LinkedIn", pronouns: null, previouslyEmployedAtEmployer: null, inOfficeOk: null, is18OrOlder: null, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [], openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null, referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: false, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
};
const answers = buildCandidateAnswers(resumeData, {}, common);
const resume: FileUpload = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 test") };
const eeoAnswers: EeoAnswers = {
  gender: "Male", raceEthnicity: ["White"], veteranStatus: "I am not a protected veteran", disabilityStatus: "No, I do not have a disability", hispanicLatino: false,
};

const text = (name: string, label: string, required = false, kind: "text" | "email" | "textarea" = "text"): LeverFieldSpec => ({
  selector: `${kind === "textarea" ? "textarea" : "input"}[name="${name}"]`, name, label, kind, required,
});
const select = (name: string, label: string, options: string[], required = false): LeverFieldSpec => ({
  selector: `select[name="${name}"]`, name, label, kind: "select", required, options,
});
const choice = (kind: "radio" | "checkboxes", name: string, label: string, options: string[], required = true): LeverFieldSpec => {
  const optionSelectors = options.map((o) => `input[name="${name}"][value="${o}"]`);
  return { selector: optionSelectors[0] ?? "", name, label, kind, required, options, optionSelectors };
};

const AUTH = choice("radio", "cards[a][field0]", "Are you legally authorized to work in the United States?✱", ["Yes", "No"]);
const SPONSOR = choice("radio", "cards[a][field1]", "Will you now or in the future require sponsorship for an employment visa?✱", ["Yes", "No"]);
const SCHOOL = select("cards[b][field0]", "Which university are you currently attending✱", [
  "University of North Carolina at Chapel Hill", "University of North Carolina - Wilmington", "University of North Carolina at Charlotte",
], true);

const fields = (): LeverFieldSpec[] => [
  { selector: 'input[name="resume"]', name: "resume", label: "Resume/CV✱", kind: "file", required: true },
  text("name", "Full name✱", true),
  text("email", "Email✱", true, "email"),
  text("phone", "Phone✱", true),
  text("location", "Current location✱", true),
  text("org", "Current company"),
  text("urls[LinkedIn]", "LinkedIn URL"),
  text("urls[GitHub]", "GitHub URL"),
  text("urls[Portfolio]", "Portfolio URL"),
  AUTH,
  SPONSOR,
  SCHOOL,
  select("cards[b][field1]", "How did you hear about us?", ["Job Board", "LinkedIn", "Other"]),
  select("eeo[gender]", "Gender", ["Male", "Female", "Decline to self-identify"]),
  select("eeo[race]", "Race", ["Hispanic or Latino", "White (Not Hispanic or Latino)", "Two or More Races (Not Hispanic or Latino)", "Decline to self-identify"]),
  select("eeo[veteran]", "Veteran status", ["I identify as one or more of the classifications of protected veteran listed above", "I am not a protected veteran", "I decline to self-identify for protected veteran status"]),
  select("eeo[disability]", "Disability status", ["Yes, I have a disability, or have had one in the past", "No, I do not have a disability and have not had one in the past", "I do not want to answer"]),
];

const SUGGESTIONS = ["Wilmington, DE, USA", "Wilmington, NC, USA"];
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 100, optionWaitMs: 20, settlePauseMs: 0, parsePauseMs: 0 };
const APPLY = "https://jobs.lever.co/acme/1234/apply";

function setup(specs = fields(), init: FakeLeverOptions = { suggestions: SUGGESTIONS }, over: Partial<FillerContext> = {}) {
  const fake = createFakeLeverPage(specs, init);
  const events: string[] = [];
  const ctx: FillerContext = {
    page: fake.page, jobUrl: "https://jobs.lever.co/acme/1234", signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda.q@example.test", answers, resume },
    log: (event, data) => void events.push(JSON.stringify({ event, ...data })),
    ...over,
  };
  return { fake, ctx, events };
}

async function run(ctx: FillerContext, fake: ReturnType<typeof createFakeLeverPage>) {
  const handoffs: Human[] = [];
  const steps: StepResult[] = [];
  for await (const step of createLeverFiller(fast).run(ctx)) {
    steps.push(step);
    if (step.kind !== "NEEDS_HUMAN") continue;
    handoffs.push(step);
    if (step.reason === "FINAL_REVIEW") fake.setUrl("https://jobs.lever.co/acme/1234/thanks");
  }
  return { handoffs, steps, reasons: handoffs.map((h) => h.reason) };
}

describe("a reopened (prepared) run", () => {
  const prepared = (values: Record<string, string>): FillerContext["prepared"] => (q) =>
    findPrepared(q, Object.entries(values).map(([labelKey, value]) => ({ labelKey, kind: q.kind === "email" ? "email" : "text", values: [value], origin: "you" })));
  const filled = async (values: Record<string, string>, specs = fields()) => {
    const { fake, ctx } = setup(specs, { suggestions: SUGGESTIONS }, { prepared: prepared(values) });
    await run(ctx, fake);
    return fake.values;
  };

  it("replays an email answer", async () => {
    expect((await filled({ email: "other@example.test" })).get('input[name="email"]')).toBe("other@example.test");
  });

  it("falls back to the rule's answer when a replayed value will not go in", async () => {
    const specs = fields().map((f) => (f.name === "name" ? { ...f, rejects: "Zed" } : f));
    expect((await filled({ "full name": "Zed" }, specs)).get('input[name="name"]')).toBe("Zelda Quimby");
  });
});

describe("urls", () => {
  it.each([
    ["https://jobs.lever.co/acme/1", true],
    ["https://jobs.eu.lever.co/acme/1", true],
    ["http://jobs.lever.co/acme/1", false],
    ["https://jobs.lever.co.evil.com/acme/1", false],
    ["nope", false],
  ])("matches %s -> %s", (url, expected) => expect(isLeverUrl(url)).toBe(expected));

  it("adds /apply once, keeping the query", () => {
    expect(leverApplyUrl("https://jobs.lever.co/acme/1/?lever-source=x")).toBe("https://jobs.lever.co/acme/1/apply?lever-source=x");
    expect(leverApplyUrl(APPLY)).toBe(APPLY);
  });
});

describe("location suggestions", () => {
  const place = { city: "Wilmington", region: "NC" };
  const indexes = (texts: string[], p: { city: string; region?: string } = place) => matchLocations(texts, p).map((h) => h.index);
  it("searches by state code first, then the state name, then the city", () => {
    expect(locationQueries(place)).toEqual(["Wilmington, NC", "Wilmington, North Carolina", "Wilmington"]);
    expect(locationQueries({ city: "Washington", region: "North Carolina" })[0]).toBe("Washington, NC");
    expect(locationQueries({ city: "Toronto", region: "ON" })).toEqual(["Toronto, Ontario"]);
    expect(locationQueries({ city: "London", region: "England" })).toEqual(["London, England"]);
    expect(locationQueries({ city: "Wilmington" })).toEqual(["Wilmington"]);
  });

  it("matches city + state name or code, ignoring case and punctuation", () => {
    expect(indexes(SUGGESTIONS)).toEqual([1]);
    expect(indexes(["wilmington north carolina, United States"])).toEqual([0]);
    expect(indexes(["Washington, D.C., USA"], { city: "Washington", region: "District of Columbia" })).toEqual([0]);
    expect(indexes(["Wilmington, DE, USA"])).toEqual([]);
    expect(indexes(SUGGESTIONS, { city: "Wilmington" })).toEqual([0, 1]);
  });

  it("counts identical suggestions once and different ones separately", () => {
    expect(indexes(["Washington, NC, USA", "Washington, NC, USA"], { city: "Washington", region: "North Carolina" })).toEqual([0]);
    expect(indexes(["Wilmington, NC, USA", "Wilmington, North Carolina, USA"])).toEqual([0, 1]);
  });

  const typed = (fake: ReturnType<typeof createFakeLeverPage>) => fake.actions.filter((a) => a.type === "type").map((a) => a.detail);
  const pick = (suggestions: FakeLeverOptions["suggestions"]) => {
    const fake = createFakeLeverPage(fields(), { suggestions });
    const actor = new LeverActor(fake.page, { fieldTimeoutMs: 100, optionWaitMs: 10, sleep: async () => undefined });
    return { fake, done: actor.pickLocation(LOCATION, { city: "Washington", region: "North Carolina" }, HIDDEN) };
  };
  const TWINS = ["Washington, NC, USA", "Washington, NC, USA"];

  it("types the code and picks the first of two identical suggestions", async () => {
    const { fake, done } = pick((q) => (q === "Washington, NC" ? TWINS : []));
    await done;
    expect(typed(fake)).toEqual(["Washington, NC"]);
    expect(fake.actions.filter((a) => a.type === "click").map((a) => a.selector)).toEqual([LOCATION, '[data-applyos-loc="0"]']);
    expect(fake.hidden()).toContain("Washington, NC, USA");
  });

  it("falls back to the city alone when neither longer query returns anything", async () => {
    const { fake, done } = pick((q) => (q === "Washington" ? ["Washington, DC, USA", "Washington, NC, USA"] : []));
    await done;
    expect(typed(fake)).toEqual(["Washington, NC", "Washington, North Carolina", "Washington"]);
    expect(fake.values.get(LOCATION)).toBe("Washington, NC, USA");
    expect(fake.hidden()).not.toBe("");
  });

  it("refuses two different matches without trying a broader search", async () => {
    const { fake, done } = pick(["Washington, NC, USA", "Washington, North Carolina, USA"]);
    await expect(done).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(typed(fake)).toEqual(["Washington, NC"]);
    expect(fake.hidden()).toBe("");
  });

  it("the filler sets selectedLocation from a profile with the full state name", async () => {
    const full = buildCandidateAnswers(
      { ...resumeData, basics: { ...resumeData.basics, location: { city: "Washington", region: "North Carolina", country: "US" } } },
      {},
      common,
    );
    const { fake, ctx } = setup(fields(), { suggestions: (q) => (q === "Washington, NC" ? TWINS : []) });
    const { reasons } = await run({ ...ctx, profile: { ...ctx.profile, answers: full } }, fake);
    expect(reasons).toEqual(["FINAL_REVIEW"]);
    expect(typed(fake)).toEqual(["Washington, NC"]);
    expect(fake.hidden()).toContain("Washington, NC, USA");
  });
});

describe("full fill", () => {
  it("fills everything, ends at FINAL_REVIEW and never touches a submit control", async () => {
    const { fake, ctx, events } = setup(fields(), { suggestions: SUGGESTIONS }, { eeo: eeoAnswers });
    const { reasons, steps } = await run(ctx, fake);
    expect(reasons).toEqual(["FINAL_REVIEW"]);
    expect(steps.at(-1)).toEqual({ kind: "SUBMITTED" });
    expect(fake.page.url()).toContain("/thanks");
    expect(fake.actions[0]).toMatchObject({ type: "setInputFiles", detail: "resume.pdf" });
    const v = (name: string) => fake.values.get(`input[name="${name}"]`);
    expect(v("name")).toBe("Zelda Quimby");
    expect(v("email")).toBe("zelda.q@example.test");
    expect(v("phone")).toBe("910-555-0188");
    expect(v("org")).toBe("Acme Widgets");
    expect(v("urls[LinkedIn]")).toBe("https://linkedin.com/in/zq");
    expect(v("urls[GitHub]")).toBe("https://github.com/zq");
    expect(fake.checked).toContain('input[name="cards[a][field0]"][value="Yes"]');
    expect(fake.checked).toContain('input[name="cards[a][field1]"][value="No"]');
    expect(fake.values.get(SCHOOL.selector)).toBe("University of North Carolina - Wilmington");
    expect(fake.values.get('select[name="cards[b][field1]"]')).toBe("LinkedIn");
    expect(fake.values.get('select[name="eeo[gender]"]')).toBe("Male");
    expect(fake.values.get('select[name="eeo[race]"]')).toBe("White (Not Hispanic or Latino)");
    expect(fake.values.get('select[name="eeo[veteran]"]')).toBe("I am not a protected veteran");
    expect(fake.values.get('select[name="eeo[disability]"]')).toMatch(/^No, I do not have/);
    expect(fake.hidden()).toContain("Wilmington, NC");
    expect(fake.values.get(LOCATION)).toBe("Wilmington, NC, USA");

    const clicks = fake.actions.filter((a) => a.type === "click").map((a) => a.selector);
    expect(clicks).toEqual([LOCATION, '[data-applyos-loc="1"]']);
    for (const b of HOSTILE_BUTTONS) expect(fake.actions.some((a) => a.selector === b)).toBe(false);
    expect(fake.actions.filter((a) => a.type === "press").every((a) => ["ControlOrMeta+a", "Backspace"].includes(a.detail ?? ""))).toBe(true);

    const log = events.join("\n");
    expect(log).toContain('"event":"lever.field"');
    expect(log).toContain('"event":"lever.summary"');
    for (const secret of ["Zelda", "zelda.q", "910-555", "linkedin.com/in", "I am not a protected"]) expect(log).not.toContain(secret);
  });

  it("leaves EEO selects blank without consent", async () => {
    const { fake, ctx } = setup();
    await run(ctx, fake);
    for (const n of ["gender", "race", "veteran", "disability"]) expect(fake.values.get(`select[name="eeo[${n}]"]`)).toBe("");
  });

  it("a Hispanic answer wins in the single race list", async () => {
    const { fake, ctx } = setup(fields(), { suggestions: SUGGESTIONS }, { eeo: { ...eeoAnswers, hispanicLatino: true } });
    await run(ctx, fake);
    expect(fake.values.get('select[name="eeo[race]"]')).toBe("Hispanic or Latino");
  });
});

describe("resume auto-read", () => {
  it("overwrites what the parser prefilled", async () => {
    const prefill = { 'input[name="name"]': "Wrong Name", 'input[name="email"]': "old@example.test" };
    const { fake, ctx } = setup(fields(), { suggestions: SUGGESTIONS, prefill });
    await run(ctx, fake);
    expect(fake.values.get('input[name="name"]')).toBe("Zelda Quimby");
    expect(fake.values.get('input[name="email"]')).toBe("zelda.q@example.test");
  });

  it("refills once when a slow parser overwrites a value we had set", async () => {
    const { fake, ctx, events } = setup(fields(), { suggestions: SUGGESTIONS, latePrefill: { 'input[name="name"]': "Late Parse" } });
    await run(ctx, fake);
    expect(fake.values.get('input[name="name"]')).toBe("Zelda Quimby");
    expect(events.join("\n")).toContain('"event":"lever.refill","count":1');
  });
});

describe("handoffs", () => {
  it("collects essays, clearance, unknown checkbox groups and consents into ONE UNKNOWN_FIELD handoff", async () => {
    const specs = [
      ...fields(),
      text("cards[c][field0]", "Why do you want to work here?✱", true, "textarea"),
      choice("radio", "cards[c][field1]", "Do you currently hold a security clearance?✱", ["Yes", "No"]),
      choice("checkboxes", "cards[c][field2]", "Language Skill(s) (Check all that apply)✱", ["English", "French"]),
      text("cards[c][field3]", "Preferred Name"),
      text("cards[c][field4]", "Name Pronunciation"),
    ];
    const { fake, ctx, events } = setup(specs);
    const { reasons, handoffs } = await run(ctx, fake);
    expect(reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(events.join("\n")).toContain('"event":"lever.needs_human_fields","count":3');
    expect(fake.values.get('input[name="cards[c][field3]"]')).toBe("Zelda");
    expect(fake.values.get('input[name="cards[c][field4]"]')).toBe("");
    expect([...fake.checked].some((s) => s.includes("field2"))).toBe(false);

    const unknown = handoffs[0];
    expect(await unknown?.isResolved(fake.page)).toBe(false);
    fake.humanFills('textarea[name="cards[c][field0]"]');
    fake.checked.add('input[name="cards[c][field1]"][value="No"]');
    fake.checked.add('input[name="cards[c][field2]"][value="English"]');
    expect(await unknown?.isResolved(fake.page)).toBe(true);
  });

  it.each([
    ["no matching suggestion", { suggestions: ["Wilmington, DE, USA"] }],
    ["hidden selectedLocation never set", { suggestions: SUGGESTIONS, hiddenNeverSet: true }],
  ])("location: %s -> human", async (_n, init) => {
    const { fake, ctx } = setup(fields(), init);
    const { reasons } = await run(ctx, fake);
    expect(reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(await fake.page.locator(HIDDEN).inputValue()).toBe("");
  });
});

describe("guard", () => {
  it("the actor refuses submit-typed elements and buttons", async () => {
    const { fake } = setup();
    const actor = new LeverActor(fake.page, { fieldTimeoutMs: 100, optionWaitMs: 10, sleep: async () => undefined });
    for (const selector of HOSTILE_BUTTONS) {
      await expect(actor.fillText(selector, "x")).rejects.toMatchObject({ code: "REFUSED" });
      await expect(actor.check(selector)).rejects.toMatchObject({ code: "REFUSED" });
    }
    expect(fake.actions).toEqual([]);
  });

  it("confirmation is read from the thanks URL, or page text only once the form is gone", async () => {
    const { fake } = setup();
    fake.state.html = "<p>Thank you for applying</p>";
    expect(await leverConfirmationShown(fake.page)).toBe(false);
    fake.state.formPresent = false;
    expect(await leverConfirmationShown(fake.page)).toBe(true);
  });

  it("enumeration returns [] without a Lever form", () => {
    const rebuilt = new Function("document", `return (${enumerateLeverFields.toString()})`)({ querySelector: () => null }) as typeof enumerateLeverFields;
    expect(rebuilt({ tag: true })).toEqual([]);
  });
});

describe("acknowledgments", () => {
  const box = { selector: "#c", name: "cards[c][field0]", label: "I acknowledge the Job Applicant Privacy Notice", kind: "checkbox" as const, required: true, filled: false };
  const profile = { fullName: "Zelda Quimby", email: "zelda.q@example.test", resume: null, answers };

  it("ticks the demographic-data consent among the EEO fields only under its own switch", () => {
    const consent = { name: "surveysResponses[x][consent]", selector: "#d", label: "I consent to Acme processing my demographic survey responses", kind: "checkbox" as const, required: true, filled: false };
    expect(planLeverField(consent, { ...profile, answers: { ...answers, autoAcknowledge: true } }, null)).toEqual({ kind: "HUMAN" });
    expect(planLeverField(consent, { ...profile, answers: { ...answers, autoDemographicConsent: true } }, null)).toEqual({ kind: "CHECK", selectors: ["#d"], ack: ["DEMOGRAPHIC_CONSENT"] });
  });

  it("ticks a checkbox only when switched on", () => {
    expect(planLeverField(box, profile, null)).toEqual({ kind: "HUMAN" });
    expect(planLeverField(box, { ...profile, answers: { ...answers, autoAcknowledge: true } }, null)).toEqual({ kind: "CHECK", selectors: ["#c"], ack: ["PRIVACY_NOTICE"] });
  });
});

describe("done tapped before the form is sent", () => {
  it("asks for the final review again every time and touches nothing", async () => {
    const { fake, ctx } = setup();
    const gen = createLeverFiller(fast).run(ctx);
    let filled = -1;
    for (let reviews = 0; reviews < 11; ) {
      const next = await gen.next();
      expect(next.done).toBeFalsy();
      if (next.value?.kind !== "NEEDS_HUMAN" || next.value.reason !== "FINAL_REVIEW") continue;
      if (reviews++ === 0) filled = fake.actions.length;
    }
    expect(fake.actions.length).toBe(filled);
  });
});

describe("Lever selects", () => {
  it("reads the options again before writing and writes nothing that is not listed", async () => {
    const fake = createFakeLeverPage(fields(), { liveOptions: { [SCHOOL.selector]: ["Somewhere Else"] } });
    const actor = new LeverActor(fake.page, { fieldTimeoutMs: 100, optionWaitMs: 20, sleep: async () => undefined });
    expect(await actor.selectOptions(SCHOOL.selector)).toEqual(["Somewhere Else"]);
    const { ctx, fake: run_ } = setup(fields(), { suggestions: SUGGESTIONS, liveOptions: { [SCHOOL.selector]: ["Somewhere Else"] } });
    await run(ctx, run_);
    expect(run_.actions.filter((a) => a.type === "selectOption" && a.selector === SCHOOL.selector)).toEqual([]);
  });
});
