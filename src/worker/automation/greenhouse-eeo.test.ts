import { describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { EeoAnswers } from "@/domain/eeo-mapping";
import type { ResumeData } from "@/db/types";
import { enumerateFormFields } from "./greenhouse/enumerate";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import type { FileUpload, FillerContext, StepResult } from "./types";

const resumeData: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda.q@example.test", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [], education: [], skills: [], certifications: [], projects: [],
};
const answers = buildCandidateAnswers(resumeData, {});
const resume: FileUpload = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 test") };
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 200, optionWaitMs: 20 };

const GENDER_ID = ["Female", "Male", "Non-binary", "I prefer not to say", "I prefer to self describe"];
const RACE = [
  "Black/African American", "East Asian", "Latinx", "Middle Eastern", "Multiracial/Multiethnic", "Indigenous/Aboriginal (e.g. Native American)",
  "Pacific Islander", "South Asian", "Southeast Asian", "White", "I prefer not to say", "I prefer to self describe",
];
const GENDER = ["Male", "Female", "Decline To Self Identify"];
const HISPANIC = ["Yes", "No", "Decline To Self Identify"];
const VETERAN = ["I am not a protected veteran", "I identify as one or more of the classifications of a protected veteran", "I don't wish to answer"];
const DISABILITY = ["Yes, I have a disability (or previously had a disability)", "No, I don't have a disability", "I don't wish to answer"];

const GROUP = '.file-upload[aria-labelledby="upload-label-resume"]';
const specs = (required = false): FakeFieldSpec[] => [
  { selector: "#first_name", label: "First Name *", kind: "text", required: true },
  { selector: "#resume", label: "Resume/CV*", kind: "file", required: true, fileGroup: GROUP },
  { selector: "#cover_letter", label: "Cover Letter", kind: "file", required: false },
  { selector: "#q_gid", label: "How do you identify? (gender identity)", kind: "combobox", required, allOptions: GENDER_ID },
  { selector: "#q_race", label: "How do you identify? (race/ethnicity)", kind: "combobox", required, allOptions: RACE, multi: true },
  { selector: "#q_trans", label: "Do you identify as transgender?", kind: "combobox", required: false, allOptions: ["Yes", "No", "I prefer not to say"] },
  { selector: "#gender", label: "Gender", kind: "combobox", required: false, allOptions: GENDER, eeoSection: true },
  { selector: "#hispanic_ethnicity", label: "Are you Hispanic/Latino?", kind: "combobox", required: false, allOptions: HISPANIC, eeoSection: true },
  { selector: "#veteran_status", label: "Veteran Status", kind: "select", required: false, options: VETERAN, eeoSection: true },
  { selector: "#disability_status", label: "Disability Status", kind: "combobox", required: false, allOptions: DISABILITY, eeoSection: true },
];

const eeo: EeoAnswers = {
  gender: "Female", raceEthnicity: ["White", "South Asian"], hispanicLatino: false, veteranStatus: "Not a veteran", disabilityStatus: "No",
};
/** Strings that must never reach a log: the stored values and the options chosen for them. */
const SENSITIVE = ["Female", "White", "South Asian", "Not a veteran", "I am not a protected veteran", "No, I don't have a disability"];

function setup(over: { specs?: FakeFieldSpec[]; eeo?: EeoAnswers | null; resume?: FileUpload | null } = {}) {
  const fake = createFakeGreenhousePage(over.specs ?? specs());
  const events: string[] = [];
  const ctx: FillerContext = {
    page: fake.page, jobUrl: "https://job-boards.greenhouse.io/acme/jobs/1", signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda.q@example.test", answers, resume: over.resume === undefined ? resume : over.resume },
    ...(over.eeo !== undefined ? { eeo: over.eeo } : {}),
    log: (event, data) => void events.push(JSON.stringify({ event, ...data })),
  };
  return { fake, ctx, events };
}

async function drive(gen: AsyncGenerator<StepResult>, fake: ReturnType<typeof createFakeGreenhousePage>) {
  const reasons: string[] = [];
  for (;;) {
    const r = await gen.next();
    if (r.done) return reasons;
    if (r.value.kind === "SUBMITTED") return reasons;
    if (r.value.kind === "NEEDS_HUMAN") {
      reasons.push(r.value.reason);
      if (r.value.reason === "FINAL_REVIEW") fake.setUrl("https://job-boards.greenhouse.io/acme/jobs/1/confirmation");
      else for (const s of specs()) fake.humanFills(s.selector);
    }
  }
}
const clicked = (fake: ReturnType<typeof createFakeGreenhousePage>) =>
  fake.actions.filter((a) => a.type === "click" && /^\[data-applyos-opt=/.test(a.selector)).map((a) => a.detail);

describe("a question that only shows after an answer", () => {
  const race: FakeFieldSpec = { selector: "#race", label: "Please identify your race", kind: "combobox", required: true, allOptions: ["White", "Asian", "Decline To Self Identify"], eeoSection: true, shownAfter: { selector: "#hispanic_ethnicity", choice: "No" } };

  it("is read again and filled from the saved race, which is never logged", async () => {
    const { fake, ctx, events } = setup({ eeo: { ...eeo, raceEthnicity: ["Asian"] }, specs: [...specs(), race] });
    const reasons = await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(clicked(fake)).toContain("Asian");
    expect(reasons).toEqual(["FINAL_REVIEW"]);
    expect(events.join("\n")).not.toContain("Asian");
  });

  it("stays the user's without a consented answer", async () => {
    const { fake, ctx } = setup({ eeo: null, specs: [...specs(), race] });
    await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(fake.actions.some((a) => a.selector === "#race")).toBe(false);
  });
});

describe("EEO fill with consented answers", () => {
  it("answers each covered question from the page's own options, several races for the multi-select, and leaves the rest", async () => {
    const { fake, ctx, events } = setup({ eeo });
    await drive(createGreenhouseFiller(fast).run(ctx), fake);

    expect(clicked(fake)).toEqual(["Female", "White", "South Asian", "Female", "No", "No, I don't have a disability"]);
    expect(fake.values.get("#veteran_status")).toBe("I am not a protected veteran");
    // transgender experience: not covered by the profile, never touched
    expect(fake.actions.some((a) => a.selector === "#q_trans")).toBe(false);

    const log = events.join("\n").toLowerCase();
    for (const v of SENSITIVE) expect(log).not.toContain(v.toLowerCase());
  });

  it("DECLINE picks the decline-like option of each list", async () => {
    const decline: EeoAnswers = { gender: "DECLINE", raceEthnicity: "DECLINE", hispanicLatino: "DECLINE", veteranStatus: "DECLINE", disabilityStatus: "DECLINE" };
    const { fake, ctx } = setup({ eeo: decline });
    await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(clicked(fake)).toEqual(["I prefer not to say", "I prefer not to say", "Decline To Self Identify", "Decline To Self Identify", "I don't wish to answer"]);
    expect(fake.values.get("#veteran_status")).toBe("I don't wish to answer");
  });

  it("races that match no option fall back to the decline option; none is ever 'self describe'", async () => {
    const { fake, ctx } = setup({ eeo: { ...eeo, raceEthnicity: ["Asian"] } });
    await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(clicked(fake)).toContain("I prefer not to say");
    expect(clicked(fake).some((t) => /self describe/i.test(t ?? ""))).toBe(false);
  });

  it("a single-select takes only the first matching race", async () => {
    const one = specs().map((s) => (s.selector === "#q_race" ? { ...s, multi: false } : s));
    const { fake, ctx } = setup({ specs: one, eeo });
    await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(clicked(fake).filter((t) => t === "White" || t === "South Asian")).toEqual(["White"]);
  });
});

describe("EEO fill without usable answers", () => {
  it.each([["null (not consented / decryption failed)", null], ["absent", undefined]])("%s -> every EEO field blank", async (_n, value) => {
    const { fake, ctx, events } = setup({ ...(value === undefined ? {} : { eeo: value }) });
    await drive(createGreenhouseFiller(fast).run(ctx), fake);
    for (const sel of ["#q_gid", "#q_race", "#q_trans", "#gender", "#hispanic_ethnicity", "#veteran_status", "#disability_status"]) {
      expect(fake.actions.some((a) => a.selector === sel)).toBe(false);
    }
    expect(events.join("\n")).not.toContain("self describe");
  });

  it("required EEO fields outside the EEO section become a human handoff", async () => {
    const { fake, ctx } = setup({ specs: specs(true), eeo: null });
    const reasons = await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(reasons).toContain("UNKNOWN_FIELD");
  });

  it("a required self-ID question the profile does not cover is handed to the human even with consent", async () => {
    const s = specs().map((x) => (x.selector === "#q_trans" ? { ...x, required: true } : x));
    const { fake, ctx } = setup({ specs: s, eeo });
    const reasons = await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(reasons).toContain("UNKNOWN_FIELD");
    expect(fake.actions.some((a) => a.selector === "#q_trans")).toBe(false);
  });
});

describe("resume upload", () => {
  it("goes to #resume only (labelled by its group heading), never the cover letter, and is verified", async () => {
    const { fake, ctx, events } = setup();
    await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(fake.files.get("#resume")?.name).toBe("resume.pdf");
    expect(fake.files.has("#cover_letter")).toBe(false);
    expect(events.join("\n")).toContain("RESUME_UPLOADED");
  });

  it("the input vanishes after the upload: the group reads as a filled required field, so it is never re-uploaded or handed off", async () => {
    const { fake, ctx } = setup();
    const reasons = await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(fake.actions.filter((a) => a.type === "setInputFiles")).toHaveLength(1);
    expect(reasons).not.toContain("UNKNOWN_FIELD");
    const now = (await fake.page.evaluate(enumerateFormFields, { tag: false })) as Array<{ selector: string; filled: boolean }>;
    expect(now.some((f) => f.selector === "#resume")).toBe(false);
    expect(now.find((f) => f.selector === GROUP)?.filled).toBe(true);
  });

  it("an upload the page did not keep is DEGRADED and handed to the human", async () => {
    const s = specs().map((x) => (x.selector === "#resume" ? { ...x, uploadDoesNotStick: true } : x));
    const { fake, ctx, events } = setup({ specs: s });
    const reasons = await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(events.join("\n")).toContain("DEGRADED:NOT_STUCK");
    expect(reasons).toContain("UNKNOWN_FIELD");
  });
});

describe("how did you hear: Other (indicate below)", () => {
  it("writes the saved source in the box it brings up", async () => {
    const list: FakeFieldSpec[] = [
      ...specs(),
      { selector: "#heard", label: "How did you hear about us?", kind: "combobox", required: true, allOptions: ["LinkedIn", "Career Fair", "Other (indicate below)"] },
      { selector: "#heard_more", label: "Please specify", kind: "text", required: false, shownAfter: { selector: "#heard", choice: "Other (indicate below)" } },
    ];
    const { fake, ctx } = setup({ specs: list });
    ctx.profile.answers = { ...answers, referralSource: "Hacker News" };
    await drive(createGreenhouseFiller(fast).run(ctx), fake);
    expect(clicked(fake)).toContain("Other (indicate below)");
    expect(fake.values.get("#heard_more")).toBe("Hacker News");
  });
});
