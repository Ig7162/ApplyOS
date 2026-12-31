import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { GenericSubmitActor } from "../submit-actors";
import { createGenericFiller } from "../generic-filler";
import type { FillerContext, PageLike, StepResult } from "../types";
import { WorkdayActor } from "./actor";
import { JOB_URL, workdayFixture, type FixtureOptions } from "./fixtures";

/** The Workday widgets and the whole flow on a real Chrome DOM, no network. Skipped where no Chrome is installed. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [
    { company: "Ohanafy", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: ["Built tests", "Shipped fixes"] },
    { company: "Campus IT", title: "Technician", location: "Wilmington, NC", startDate: "2024-01", endDate: "2025-05", highlights: ["Fixed laptops"] },
  ],
  education: [{ institution: "UNC Wilmington", degree: "BS", field: "Computer Science (Digital Arts)", startDate: "2022-08", endDate: "2026-12", gpa: "3.4" }],
});
const common = {
  authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false, residenceState: null, referralSource: "LinkedIn", pronouns: null,
  previouslyEmployedAtEmployer: false, inOfficeOk: null, is18OrOlder: true, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [],
  openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null,
  referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: true, autoAcceptArbitration: false, eSignatureName: "Zelda Quimby", autoESign: true, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
};
const eeo = { gender: "Female", hispanicLatino: false, raceEthnicity: "DECLINE" as const, veteranStatus: "DECLINE" as const, disabilityStatus: "No, I do not have a disability" };

const fast = { settlePauseMs: 0, parsePauseMs: 100, pollMs: 50, formWaitMs: 1000, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 500, optionWaitMs: 800, fieldTimeoutMs: 4000 };

interface Recorded {
  step: string;
  submitted: number;
  removed: number;
  enters: number;
  uploads?: number;
  clicks: string[];
  saved: Record<string, Record<string, string>>;
}

describe.skipIf(!executablePath)("Workday on a real browser DOM", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  const open = async (options: FixtureOptions): Promise<Page> => {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: workdayFixture(options) }));
    return page;
  };
  const recorded = (page: Page): Promise<Recorded> => page.evaluate(() => (window as unknown as { wd: Recorded }).wd);

  /** Runs to FINAL_REVIEW, with `user` acting at every other handoff as a person would. */
  async function run(page: Page, user: (p: Page, step: string) => Promise<void>, more: Partial<FillerContext> = {}, settings: typeof common = common) {
    const events: Array<Record<string, unknown>> = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: JOB_URL,
      signal: new AbortController().signal,
      profile: {
        fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}, settings),
        resume: { name: "zelda.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") },
      },
      workday: { find: async () => ({ status: "ACTIVE" }), credentials: async () => ({ email: "zelda@example.test", password: "Fixture-pass-1" }), create: async () => null, setStatus: async () => {} },
      log: (event, data) => void events.push({ event, ...data }),
      ...more,
    };
    const handoffs: Array<{ step: string; reason: string; detail: string }> = [];
    let final: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      const { step } = await recorded(page);
      handoffs.push({ step, reason: result.reason, detail: result.detail ?? "" });
      if (result.reason === "FINAL_REVIEW") {
        final = result;
        break;
      }
      await user(page, step);
    }
    return { events, handoffs, final, wd: await recorded(page) };
  }

  const saveAndContinue = async (p: Page) => {
    await p.click('[data-automation-id="pageFooterNextButton"]');
    await p.waitForSelector('[data-automation-id="loadingSpinner"]', { state: "detached" });
  };
  const person = async (p: Page, step: string) => {
    if (step === "info") await p.fill("#addressLine1", "1 Main St");
    if (step === "selfid") {
      await p.fill("#signName", "Zelda Quimby");
      for (const [part, v] of [["Month", "01"], ["Day", "02"], ["Year", "2027"]]) await p.fill(`[data-automation-id="dateSection${part}-input"]`, v!);
      if ((await p.locator('input[type="checkbox"]:checked').count()) === 0) await p.check("#dis2");
    }
    await saveAndContinue(p);
  };

  for (const dates of ["covered", "tiny"] as const) {
    it(`fills From and To where the date input is ${dates}`, async () => {
      const page = await open({ start: "experience", dates });
      const { wd, events } = await run(page, person);
      const log = events.filter((e) => e.event === "generic.field").map((e) => `${String(e.label)} | ${String(e.outcome)}`).join("\n");
      expect(wd.saved.experience, log).toMatchObject({ from1: "06/2026", from2: "01/2024", to2: "05/2025", first1: "2022", last1: "2026" });
      expect(log).not.toContain("DEGRADED");
      expect(wd.submitted).toBe(0);
      await page.close();
    }, 90_000);
  }

  it("waits for a slow school search, and fills the degree under it", async () => {
    const page = await open({ start: "experience", slowLists: true });
    const { wd, events } = await run(page, person);
    const log = events.filter((e) => e.event === "generic.field").map((e) => `${String(e.label)} | ${String(e.outcome)}`).join("\n");
    expect(wd.saved.experience, log).toMatchObject({ school1: "University of North Carolina Wilmington", degree1: "Bachelor's Degree", field1: "Computer Science" });
    expect(wd.submitted).toBe(0);
    await page.close();
  }, 90_000);

  it("takes Other for a school that is not listed, and fills the degree under it", async () => {
    const page = await open({ start: "experience", unlistedSchool: true });
    const { wd, events } = await run(page, person);
    const log = events.filter((e) => e.event === "generic.field").map((e) => `${String(e.label)} | ${String(e.outcome)}`).join("\n");
    expect(wd.saved.experience, log).toMatchObject({ school1: "Other", degree1: "Bachelor's Degree", field1: "Computer Science" });
    expect(wd.submitted).toBe(0);
    await page.close();
  }, 90_000);

  it("closes a list that only a click beside it closes", async () => {
    const page = await open({ start: "info", unlistedSchool: true });
    await page.goto(JOB_URL);
    const actor = new WorkdayActor(page, { fieldTimeoutMs: 4000, optionWaitMs: 1200, sleep: (ms) => page.waitForTimeout(ms) });
    await expect(actor.pickComboboxOption("#source", "Billboard", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(await page.locator("[data-popup]").count()).toBe(0);
    await page.close();
  }, 30_000);

  it("leaves no list open over the next field when nothing in it fits", async () => {
    const page = await open({ start: "info", slowLists: true });
    await page.goto(JOB_URL);
    const actor = new WorkdayActor(page, { fieldTimeoutMs: 4000, optionWaitMs: 1200, sleep: (ms) => page.waitForTimeout(ms) });
    await expect(actor.pickComboboxOption("#source", "Billboard", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(await page.locator("[data-popup]").count()).toBe(0);
    await actor.pickComboboxOption("#state", "North Carolina", []);
    expect(await page.textContent("#state")).toBe("North Carolina");
    await page.close();
  }, 90_000);

  it("goes from the posting to the review page without pressing Submit", async () => {
    const page = await open({});
    const { wd, handoffs, final, events } = await run(page, person);
    const log = events.filter((e) => e.event === "generic.field").map((e) => `${String(e.label)} | ${String(e.outcome)}`).join("\n");

    expect(handoffs.map((h) => [h.step, h.reason]), log).toEqual([["info", "UNKNOWN_FIELD"], ["selfid", "UNKNOWN_FIELD"], ["review", "FINAL_REVIEW"]]);
    expect(wd.saved.info, log).toMatchObject({
      source: "LinkedIn", candidateIsPreviousWorker: "No", country: "United States of America", firstName: "Zelda", lastName: "Quimby", city: "Wilmington",
      state: "North Carolina", postalCode: "28403", phoneType: "Mobile", phoneCode: "United States of America (+1)", phoneNumber: "(910) 555-0188", extension: "",
    });
    expect(wd.saved.experience, log).toMatchObject({
      // The parser's mangled entry is overwritten with the saved one.
      jobTitle1: "Software Engineer Intern", company1: "Ohanafy", current1: "on", from1: "06/2026", description1: "Built tests\nShipped fixes",
      jobTitle2: "Technician", company2: "Campus IT", location2: "Wilmington, NC", current2: "", from2: "01/2024", to2: "05/2025",
      school1: "University of North Carolina Wilmington", degree1: "Bachelor's Degree", field1: "Computer Science", gpa1: "3.4", first1: "2022", last1: "2026",
    });
    expect(wd.saved.experience).not.toHaveProperty("company3");
    expect(wd.saved.questions).toEqual({ q1: "Yes", q2: "No", q3: "Yes" });
    // No consent to self-identify: nothing there is touched. The terms box is covered by the user's opt-in.
    expect(wd.saved.disclosures).toEqual({ gender: "Select One", hispanic: "Select One", veteran: "Select One", terms: "on" });
    expect(handoffs[1]?.detail).toContain("Name");
    expect(wd.uploads).toBe(1);
    expect(wd.removed).toBe(0);
    expect(wd.submitted).toBe(0);
    expect(wd.clicks).not.toContain("Submit");
    expect(final?.submit?.ats).toBe("generic");
    // What automatic submission or "tap to submit" would press: exactly one control. Located only, not pressed.
    await expect(new GenericSubmitActor(page).locate()).resolves.toBeDefined();
    expect((await recorded(page)).submitted).toBe(0);
    expect(events.filter((e) => e.event === "workday.page").map((e) => e.step)).toEqual(["my_information", "my_experience", "application_questions", "voluntary_disclosures", "self_identify", "review"]);
    expect(JSON.stringify(events)).not.toContain("zelda@");
    expect(JSON.stringify(events)).not.toContain("Fixture-pass");
  }, 120_000);

  it("opens a social-first wall through Sign in with email only, and signs in", async () => {
    const page = await open({ socialFirst: true });
    const { handoffs } = await run(page, person);
    expect(handoffs.map((h) => h.reason)).not.toContain("WORKDAY_ACCOUNT");
    expect(handoffs.at(-1)).toMatchObject({ step: "review", reason: "FINAL_REVIEW" });
    // Kept across the reload that returns to the job.
    expect(await page.evaluate(() => sessionStorage.getItem("pressed"))).toMatch(/^(Sign in with email;)+$/);
  }, 120_000);

  it("asks to create an account at a social-first wall, clicking nothing first", async () => {
    const page = await open({ socialFirst: true });
    const ctx: FillerContext = {
      page, jobUrl: JOB_URL, signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}, common), resume: null },
      workday: { find: async () => null, credentials: async () => null, create: async () => null, setStatus: async () => {} },
    };
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      expect(result.reason).toBe("WORKDAY_ACCOUNT");
      expect(await result.isResolved(page)).toBe(false);
      break;
    }
    expect(await page.evaluate(() => sessionStorage.getItem("pressed"))).toBeNull();
  }, 90_000);

  it("signs the disability form's name and date under the permission, after the saved answer", async () => {
    const page = await open({ start: "disclosures" });
    const { wd, handoffs } = await run(page, person, { eeo });
    expect(handoffs.map((h) => h.step)).not.toContain("selfid");
    expect(wd.saved.selfid?.signName).toBe("Zelda Quimby");
    expect(wd.saved.selfid?.signDate).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(wd.submitted).toBe(0);
    await page.close();
  }, 90_000);

  it("answers self-identification only from consented answers, and leaves the signature to the user without the permission", async () => {
    const page = await open({ start: "disclosures" });
    const signed: string[] = [];
    const { wd } = await run(page, async (p, step) => {
      if (step === "selfid") signed.push(await p.inputValue("#signName"), await p.inputValue('[data-automation-id="dateSectionDay-input"]'));
      await person(p, step);
    }, { eeo }, { ...common, autoESign: false });
    expect(wd.saved.disclosures).toMatchObject({ gender: "Female", hispanic: "No", veteran: "I do not wish to answer" });
    expect(wd.saved.selfid?.disability).toBe("No, I do not have a disability and have not had one in the past");
    expect(signed).toEqual(["", ""]);
    expect(wd.submitted).toBe(0);
  }, 90_000);

  it("leaves the terms box to the user without the opt-in", async () => {
    const page = await open({ start: "disclosures" });
    const { handoffs, wd } = await run(page, async (p, step) => {
      if (step === "disclosures") await p.check("#terms");
      await person(p, step);
    }, {}, { ...common, autoAcknowledge: false });
    expect(handoffs[0]).toMatchObject({ step: "disclosures", reason: "UNKNOWN_FIELD" });
    expect(wd.saved.selfid?.disability).toBe("I do not want to answer");
  }, 90_000);

  it("flags entries the resume parser added beyond the profile, and deletes nothing", async () => {
    const page = await open({ start: "experience", parsedJobs: 3 });
    const { handoffs, wd } = await run(page, person);
    expect(handoffs[0]).toMatchObject({ step: "experience" });
    expect(handoffs[0]?.detail).toContain("1 more work or education entry");
    expect(wd.removed).toBe(0);
    expect(wd.saved.experience).toMatchObject({ company1: "Ohanafy", company2: "Campus IT", company3: "Ghost LLC", jobTitle3: "Member" });
  }, 90_000);

  it("shows a rejected page to the model once, then to the user once", async () => {
    const page = await open({ start: "questions", serverRequiresNote: true });
    const prompts: string[] = [];
    const ai = {
      facts: { authorizedToWork: true, sponsorship: true, relocation: false, previousEmployer: true },
      context: { company: "Acme", role: "Engineer", candidate: { name: "Zelda Quimby", experience: [], education: [], skills: [], projects: [] } },
      ask: async (_role: string, messages: Array<{ content: string }>) => {
        prompts.push(messages[1]!.content);
        return { ok: true as const, text: '{"actions":[],"page_state":"form"}', provider: "groq" as const };
      },
      usage: () => ({ calls: prompts.length }),
    } as unknown as NonNullable<FillerContext["ai"]>;
    const { handoffs, events, wd } = await run(page, async (p, step) => {
      if (step === "questions") await p.fill("#note", "I like testing.");
      await person(p, step);
    }, { ai });
    expect(handoffs.filter((h) => h.step === "questions").map((h) => h.detail.slice(0, 24))).toEqual(["The site did not accept "]);
    expect(events.filter((e) => e.event === "agent.step" && e.outcome === "rejected")).toHaveLength(1);
    expect(prompts.filter((p) => p.includes("role interest answer is required"))).toHaveLength(1);
    expect(wd.submitted).toBe(0);
  }, 90_000);

  it("never guesses a day, picks no option that is not there, and presses Enter only in a search box", async () => {
    const page = await open({ start: "info" });
    await page.goto(JOB_URL);
    const actor = new WorkdayActor(page, { fieldTimeoutMs: 4000, optionWaitMs: 600, sleep: (ms) => page.waitForTimeout(ms) });
    await expect(actor.pickComboboxOption("#state", "Texas", [])).rejects.toMatchObject({ code: "NO_OPTION", optionsSeen: 3 });
    expect(await page.textContent("#state")).toBe("Select One");
    expect(await page.locator("[data-popup]").count()).toBe(0);
    expect(await actor.listComboboxOptions("#phoneType")).toEqual(["Home", "Mobile", "Work"]);
    await expect(actor.pickComboboxOption("#source", "Billboard", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    await actor.pickComboboxOption("#source", "LinkedIn", []);
    await expect(actor.pressKey("#source", "Enter")).rejects.toMatchObject({ code: "REFUSED" });

    expect((await recorded(page)).enters).toBeGreaterThan(0);
    expect((await recorded(page)).submitted).toBe(0);
    await page.setContent('<input type="text" data-automation-id="dateSectionMonth-input" data-applyos-aid="g1"><input type="text" data-automation-id="dateSectionDay-input"><input type="text" data-automation-id="dateSectionYear-input">');
    await page.route(JOB_URL, (route) => route.fulfill({ contentType: "text/html", body: "<div></div>" }));
    await expect(actor.fillText('[data-applyos-aid="g1"]', "2026-12", "text")).rejects.toMatchObject({ code: "REFUSED" });
    await actor.fillText('[data-applyos-aid="g1"]', "January 4, 2027", "text");
    expect(await page.locator("input").evaluateAll((all) => all.map((i) => (i as HTMLInputElement).value))).toEqual(["01", "04", "2027"]);
  }, 90_000);
});
