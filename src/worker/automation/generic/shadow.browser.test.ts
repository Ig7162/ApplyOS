import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller } from "../generic-filler";
import { installNameShim } from "../greenhouse-filler";
import { withValues } from "../recheck";
import type { FillerContext, PageLike, StepResult } from "../types";
import { hasValidationErrors } from "../auto-submit";
import { captureFieldStructure } from "../failure-snapshot";
import { GenericActor } from "./actions";
import { classifyClick } from "./clicks";
import { installDom, readShadowText } from "./dom";
import { refineScan } from "./refine";
import { pageScanSchema, scanPage } from "./scan";
import { avature, AVATURE_URL, paylocity, SR_JOB, srForm, srPosting } from "./shadow-fixtures";

/** Shadow DOM, resume-first and repeated-panel forms on a real Chrome DOM, no network. Skipped without Chrome. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [
    { company: "Ohanafy", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: [] },
    { company: "Campus IT", title: "Technician", startDate: "2024-01", endDate: "2025-05", highlights: [] },
  ],
  education: [{ institution: "UNC Wilmington", degree: "BS", field: "Computer Science", startDate: "2022-08", endDate: "2026-12" }],
});
const settings = {
  authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false, residenceState: null, referralSource: "LinkedIn", pronouns: null,
  previouslyEmployedAtEmployer: false, inOfficeOk: null, is18OrOlder: true, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [],
  openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null,
  referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: true, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
};
const fast = { settlePauseMs: 0, parsePauseMs: 50, pollMs: 50, formWaitMs: 1500, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 300, optionWaitMs: 800, fieldTimeoutMs: 4000 };

describe.skipIf(!executablePath)("forms the plain DOM does not show", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  const open = async (route: (url: string) => string): Promise<Page> => {
    const page = await browser.newPage();
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: route(r.request().url()) }));
    return page;
  };
  const scanOf = async (page: Page) => {
    await page.evaluate(installNameShim);
    await page.evaluate(installDom);
    return refineScan(pageScanSchema.parse(await page.evaluate(scanPage, { tag: true, max: 250, maxControls: 120 })));
  };

  /** Runs until the filler asks for the person the first time it cannot go on (or at the final review). */
  async function run(page: Page, jobUrl: string) {
    const events: Array<Record<string, unknown>> = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl,
      signal: new AbortController().signal,
      profile: {
        fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}, settings),
        resume: { name: "zelda.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") },
      },
      log: (event, data) => void events.push({ event, ...data }),
    };
    let asked: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      asked = result;
      break;
    }
    const log = events.map((e) => JSON.stringify(e)).join("\n");
    return { asked, events, log };
  }

  it("reads and fills a web-component form across two pages and never presses Submit", async () => {
    const page = await open((url) => (url === SR_JOB ? srPosting : srForm));
    await page.goto("https://jobs.example.test/oneclick-ui/x");
    const first = await scanOf(page);
    // The 245 options of the closed country list are not walked.
    expect(await page.locator("spl-select-option").count()).toBeGreaterThanOrEqual(245);
    expect(first.shadowHosts).toBeLessThan(40);
    expect(first.fields.map((f) => `${f.kind}:${f.label}`)).toEqual([
      "file:Upload profile image", "file:Choose a file", "text:First name*", "text:Last name*", "email:Email*", "email:Confirm your email*",
      "combobox:City", "tel:Phone number", "text:LinkedIn", "text:Website", "file:Resume", "textarea:Let the company know about your interest...",
    ].map((v) => (v === "file:Resume" ? expect.stringMatching(/^file:/) : v)));
    expect(first.controls.find((c) => c.text === "Next")).toMatchObject({ type: "button", role: "button" });

    const { asked, log } = await run(page, SR_JOB);
    const sr = await page.evaluate(() => (window as unknown as { sr: { submitted: number; indeed: number; pages: number; uploads: Record<string, string>; values: Record<string, string> } }).sr);
    expect(asked?.reason, log).toBe("FINAL_REVIEW");
    expect(sr, log).toMatchObject({
      submitted: 0, indeed: 0, pages: 3,
      uploads: { "spl-dropzone-file-input-1": "zelda.pdf" },
      values: {
        "first-name-input": "Zelda", "last-name-input": "Quimby", "email-input": "zelda@example.test", "confirm-email-input": "zelda@example.test",
        city: "Wilmington, NC, USA", "Are you legally authorized to work in the United States? *": "Yes", sp: "No",
      },
    });
    expect(Object.keys(sr.uploads)).toEqual(["spl-dropzone-file-input-1"]);
    expect(sr.values["spl-form-element_5"]).toContain("910");
  }, 120_000);

  it("refuses a component's submit button and reads values back through shadow roots", async () => {
    const page = await open(() => srForm);
    await page.goto("https://jobs.example.test/oneclick-ui/x");
    const scan = await scanOf(page);
    const first = scan.fields.find((f) => f.label === "First name*")!;
    await page.locator(first.selector).fill("Zelda");
    const values = await withValues(page, (await scanOf(page)).fields);
    expect(values.find((f) => f.label === "First name*")?.value).toBe("Zelda");
    await page.evaluate(() => {
      document.getElementById("root")!.innerHTML = '<form><input aria-label="Email"><spl-button type="submit">Apply</spl-button></form>';
    });
    const [apply] = (await scanOf(page)).controls;
    expect(apply).toMatchObject({ text: "Apply", type: "submit", inForm: true, inShadow: true });
    const none = { education: 0, experience: 0 };
    expect(classifyClick(apply!, { hasForm: false, entries: none, added: none })).toBeNull();
    const actor = new GenericActor(page, { fieldTimeoutMs: 3000, optionWaitMs: 300, sleep: (ms) => page.waitForTimeout(ms) });
    await expect(actor.fillText(apply!.selector, "x", "text")).rejects.toMatchObject({ code: "REFUSED" });

    // Confirmation wording, validation errors and failure snapshots are read through shadow roots too.
    await page.evaluate(() => {
      const host = document.createElement("div");
      host.id = "h";
      host.attachShadow({ mode: "open" }).innerHTML = '<p>Thank you for applying</p><p role="alert">City is required</p><label for="c">City</label><input id="c" data-applyos-aid="zz">';
      document.body.appendChild(host);
    });
    expect(await page.evaluate(readShadowText)).toContain("Thank you for applying");
    expect(await page.evaluate(hasValidationErrors)).toBe(true);
    expect(JSON.stringify(await page.evaluate(captureFieldStructure, { selector: '[data-applyos-aid="zz"]' }))).toContain('"City"');
    await page.close();
  }, 60_000);

  for (const lazy of [false, true]) {
    it(`uploads on a resume-first page${lazy ? " that needs its From Device pressed" : ""} and leaves the password to the person`, async () => {
      const page = await open(() => avature(lazy));
      const { asked, log } = await run(page, AVATURE_URL);
      const av = await page.evaluate(() => (window as unknown as { av: { uploaded: string; method: number; submitted: number } }).av);
      expect(av, log).toMatchObject({ uploaded: "zelda.pdf", method: lazy ? 1 : 0, submitted: 0 });
      expect(asked?.reason, log).toBe("LOGIN_REQUIRED");
      expect(asked?.detail).toMatch(/Choose a password/);
      expect(await page.locator("#p1").inputValue()).toBe("");
      await page.close();
    }, 90_000);
  }

  it("keeps employer panels apart from the candidate and answers div and button yes/no pairs", async () => {
    const page = await open(() => paylocity);
    await page.goto("https://recruiting.example.test/apply");
    const scan = await scanOf(page);
    const labels = scan.fields.map((f) => f.label);
    expect(labels).toContain("Country");
    expect(labels).toContain("State");
    expect(scan.fields.filter((f) => f.widget === "choice").map((f) => [f.kind, f.options])).toEqual([["yesno", ["Yes", "No"]], ["yesno", ["Yes", "No"]]]);
    expect(scan.fields.find((f) => f.label === "Company Name (Work Experience 2)")?.entry).toEqual({ section: "experience", index: 2 });
    expect(scan.fields.find((f) => f.label.startsWith("How many years"))?.entry).toBeUndefined();

    const { log } = await run(page, "https://recruiting.example.test/apply");
    const value = (id: string) => page.locator(`#${id}`).inputValue();
    expect([await value("co1"), await value("pos1"), await value("co2"), await value("pos2")], log).toEqual(["Ohanafy", "Software Engineer Intern", "Campus IT", "Technician"]);
    for (const id of ["ph1", "ad1", "ci1", "zip1", "ph2", "ci2"]) expect(await value(id), `${id}\n${log}`).toBe("");
    expect(await page.locator(".q button.selected").textContent(), log).toBe("Yes");
    await page.close();
  }, 90_000);
});
