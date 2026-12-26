import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller } from "../generic-filler";
import { installNameShim } from "../greenhouse-filler";
import type { FillerContext, PageLike, StepResult } from "../types";
import { GenericActor } from "./actions";
import { installDom } from "./dom";
import { refineScan } from "./refine";
import { pageScanSchema, scanPage } from "./scan";
import { AVATURE_APPLY, avatureForm, PAYLOCITY_APPLY, paylocityApply } from "./realsites-fixtures";

/** Forms as reported from real runs, on a real Chrome DOM, no network. Skipped without Chrome. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [
    { company: "Ohanafy", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: ["Built an importer"] },
    { company: "Campus IT", title: "Technician", startDate: "2024-01", endDate: "2025-05", highlights: [] },
  ],
  education: [{ institution: "UNC Wilmington", degree: "BS", field: "Computer Science", startDate: "2022-08", endDate: "2026-12" }],
});
const settings = {
  authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false, residenceState: null, referralSource: "LinkedIn", pronouns: null,
  previouslyEmployedAtEmployer: false, inOfficeOk: null, is18OrOlder: true, preferredCodingLanguage: null, languages: ["English"], offerDeadline: null, locationPreferences: [],
  openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null,
  referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: true, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
};
const fast = { settlePauseMs: 0, parsePauseMs: 50, pollMs: 50, formWaitMs: 800, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 300, optionWaitMs: 800, fieldTimeoutMs: 4000 };

describe.skipIf(!executablePath)("forms as the real sites build them", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  const scanOf = async (page: Page) => {
    await page.evaluate(installNameShim);
    await page.evaluate(installDom);
    return refineScan(pageScanSchema.parse(await page.evaluate(scanPage, { tag: true, max: 250, maxControls: 120 })));
  };

  /** Resumes through `handoffs` requests for the person, without the person changing anything. */
  async function run(page: Page, jobUrl: string, handoffs = 1) {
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
    const asked: Array<Extract<StepResult, { kind: "NEEDS_HUMAN" }>> = [];
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      asked.push(result);
      if (asked.length >= handoffs || result.reason === "FINAL_REVIEW") break;
    }
    const log = events.map((e) => JSON.stringify(e)).join("\n");
    return { asked, events, log };
  }

  it("presses Next once on a form the server hands back, and answers the entries by rule", async () => {
    const page = await browser.newPage();
    const posts: URLSearchParams[] = [];
    let serve = 0;
    await page.route("**/*", (r) => {
      if (r.request().method() === "POST") posts.push(new URLSearchParams(r.request().postData() ?? ""));
      return r.fulfill({ contentType: "text/html", body: avatureForm((serve += 1)) });
    });
    await page.goto(AVATURE_APPLY);
    const scan = await scanOf(page);
    const entries = scan.fields.filter((f) => f.entry).map((f) => `${f.entry!.index}:${f.label.replace(/ \(.*/, "")}`);
    expect(entries).toEqual(expect.arrayContaining(["1:Is current position?", "2:Is current position?"]));

    const { asked, events, log } = await run(page, AVATURE_APPLY, 4);
    expect(posts, log).toHaveLength(1);
    expect(asked[0]?.reason, log).toBe("UNKNOWN_FIELD");
    expect(asked[0]?.detail).toContain("Home Address");
    expect(Object.fromEntries(posts[0]!), log).toMatchObject({
      first: "Zelda", company1: "Ohanafy", company2: "Campus IT", current1: "Yes", current2: "No",
      startm1: "June", starty1: "2026", startm2: "January", starty2: "2024", language: "English", written: "", spoken: "",
    });
    expect(events.filter((e) => e.event === "agent.deferred")).toEqual([]);
    expect(log).not.toContain("DEGRADED:REFUSED");
  }, 120_000);

  it("reads react-widgets dropdowns, one work and one education entry under div headings, and fills from the history", async () => {
    const page = await browser.newPage();
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: paylocityApply }));
    await page.goto(PAYLOCITY_APPLY);
    const scan = await scanOf(page);
    const seen = scan.fields.map((f) => `${f.kind}:${f.label}`);
    expect(seen.filter((v) => /Matplotlib|Skills|Unlabelled/.test(v)), seen.join("\n")).toEqual([]);
    expect(scan.panels, seen.join("\n")).toEqual({ experience: 1, education: 1 });
    expect(scan.fields.filter((f) => f.entry?.section === "experience").length, seen.join("\n")).toBe(12);
    expect(scan.fields.find((f) => f.label.startsWith("Have you worked"))).toMatchObject({ kind: "combobox", widget: "menu", filled: false, required: true });

    const { asked, log, events } = await run(page, PAYLOCITY_APPLY);
    const got = await page.evaluate(() => {
      const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
      const shown = (id: string) => document.getElementById(id)!.querySelector(".rw-input")!.textContent;
      return {
        sent: (window as unknown as { sent: { submitted: number; enters: number; files: string[] } }).sent,
        company: value("workHistory.companyName.0"), position: value("workHistory.position.0"), phone: value("workHistory.companyPhone.0"),
        duties: value("workHistory.responsibilities.0"), city: value("public-candidate-work-history-address-0-city"),
        zip: value("public-candidate-work-history-address-0-zip"), workState: shown("public-candidate-work-history-address-0-state"),
        country: value("public-candidate-work-history-address-0-country"), start: value("txt-workHistory-startDate-0"),
        current: (document.getElementById("workHistory.currentlyWorking.0") as HTMLInputElement).checked,
        contact: shown("workHistory.mayWeContactSupervisor.0"), school: value("educationHistory.name.0"), study: value("educationHistory.areaOfStudy.0"),
        worked: shown("info.haveYouWorkedWithUsBefore"), sms: shown("info.smsOptedIn"),
        heard: Array.from(document.querySelectorAll<HTMLInputElement>('input[name="hear"]')).map((i) => i.checked),
        homeCity: value("public-site-address-city"),
      };
    });
    expect(got, log).toMatchObject({
      sent: { submitted: 0, enters: 0, files: ["btn-resume"] },
      company: "Ohanafy", position: "Software Engineer Intern", phone: "", duties: "Built an importer",
      city: "", zip: "", workState: "--", country: "", start: "", current: true, contact: "--",
      school: "UNC Wilmington", study: "Computer Science", worked: "No", sms: "--", heard: [false, true, false], homeCity: "Wilmington",
    });
    expect(asked[0]?.reason, log).toBe("UNKNOWN_FIELD");
    expect(events.filter((e) => e.event === "ai.field")).toEqual([]);
  }, 120_000);

  it("types a date into a masked box", async () => {
    const page = await browser.newPage();
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: paylocityApply }));
    await page.goto(PAYLOCITY_APPLY);
    const scan = await scanOf(page);
    const box = scan.fields.find((f) => f.label.startsWith("Available to Start"))!;
    expect(box.widget).toBe("datepicker");
    await new GenericActor(page satisfies PageLike, { ...fast, sleep: async () => undefined }).fillDate(box.selector, "2027-01-04");
    expect(await page.locator(box.selector).inputValue()).toBe("01/04/2027");
  }, 60_000);

  it("hands a block page over once, without loading it again", async () => {
    const page = await browser.newPage();
    let served = 0;
    await page.route("**/*", (r) => {
      if (r.request().resourceType() === "document") served += 1;
      return r.fulfill({ status: 403, contentType: "text/html", body: "<main><h1>Access is temporarily restricted</h1><p>We detected unusual activity from your device or network.</p></main>" });
    });
    const { asked, events } = await run(page, "https://jobs.blocked.test/Acme/1");
    expect(asked[0]).toMatchObject({ code: "SITE_BLOCKED", detail: "This site blocks automated browsers. Apply in your own browser." });
    expect(await asked[0]!.isResolved(page)).toBe(false);
    expect(served).toBe(1);
    expect(events.some((e) => e.event === "agent.site_blocked")).toBe(true);
  }, 60_000);

  it("finds a single entry from its Delete button alone", async () => {
    const page = await browser.newPage();
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: `<form><div><label>Your city <input></label></div><div>
      <label>Company <input></label><label>City <input></label><button type="button">Remove this work experience</button></div></form>` }));
    await page.goto("https://jobs.example.test/x");
    const scan = await scanOf(page);
    expect(scan.fields.map((f) => [f.label, f.entry?.section ?? null])).toEqual([
      ["Your city", null], ["Company (Work Experience 1)", "experience"], ["City (Work Experience 1)", "experience"],
    ]);
  }, 60_000);
});
