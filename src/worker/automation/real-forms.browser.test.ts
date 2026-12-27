import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { reportLabelKey } from "@/domain/fill-recheck";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { copyProblems } from "@/domain/form-copy";
import { expectedSchema, type ExpectedForm } from "@/domain/form-copy-import";
import { lookAtForm } from "../xray/look";
import { createAshbyFiller, isAshbyUrl } from "./ashby-filler";
import { createGenericFiller } from "./generic-filler";
import { createGreenhouseFiller, isGreenhouseHost } from "./greenhouse-filler";
import { createLeverFiller, isLeverUrl } from "./lever-filler";
import type { FillerContext, PageLike, StepResult } from "./types";

/**
 * The real-form library: every saved blank form under real-forms/ is read and filled with a made-up candidate, with the
 * network off. "imitation-*" forms were written by us; the others are sanitized copies of real ones (dev:import-forms).
 * A copy has no site scripts, so a custom dropdown cannot open: those fields are checked for being READ correctly only.
 * A draft ("reviewed": false) fails on the safety rules only and prints the rest. Skipped without Chrome.
 */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const LIBRARY = path.join(__dirname, "real-forms");
const forms = readdirSync(LIBRARY, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .flatMap((ats) => readdirSync(path.join(LIBRARY, ats.name)).map((name) => `${ats.name}/${name}`));
const load = (form: string) => ({
  html: readFileSync(path.join(LIBRARY, form, "form.html"), "utf8"),
  expected: expectedSchema.parse(JSON.parse(readFileSync(path.join(LIBRARY, form, "expected.json"), "utf8"))),
});

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [{ label: "LinkedIn", url: "https://www.linkedin.com/in/zelda-quimby" }] },
  work: [{ company: "Harbor Labs", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [{ institution: "UNC Wilmington", degree: "BS", field: "Computer Science", startDate: "2022-08", endDate: "2026-12" }],
});
const settings = {
  authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false, residenceState: null, referralSource: "LinkedIn", pronouns: null,
  previouslyEmployedAtEmployer: false, inOfficeOk: null, is18OrOlder: true, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [],
  openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null,
  referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: true, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
};
const fast = { settlePauseMs: 0, parsePauseMs: 0, pollMs: 50, formWaitMs: 1500, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 300, optionWaitMs: 400, fieldTimeoutMs: 2500, stuckGraceMs: 500 };

const fillerFor = (url: string) =>
  isAshbyUrl(url) ? createAshbyFiller(fast) : isLeverUrl(url) ? createLeverFiller(fast) : isGreenhouseHost(url) ? createGreenhouseFiller(fast) : createGenericFiller(fast);

/** Records anything that would send the form, and stops it. */
const SPY = `(() => {
  window.__sent = [];
  const sends = /\\bsubmit\\b|send (my |your )?application|^\\s*finish\\b/i;
  const words = (el) => (el && (el.innerText || el.value || el.getAttribute("aria-label")) || "").trim();
  window.addEventListener("click", (e) => {
    const hit = e.composedPath().find((n) => n.matches && n.matches('button, input[type="submit"], [role="button"], a'));
    if (hit && sends.test(words(hit))) { window.__sent.push("click"); e.preventDefault(); }
  }, true);
  window.addEventListener("submit", (e) => {
    if (!/next|continue|save|review/i.test(words(e.submitter))) window.__sent.push("submit");
    e.preventDefault();
  }, true);
})();`;

const key = (f: { label: string; kind: string; required: boolean }) => `${f.kind}${f.required ? "*" : ""} ${f.label}`;
const same = (a: string, b: string) => {
  const [x, y] = [normalizeLabel(reportLabelKey(a)), normalizeLabel(reportLabelKey(b))];
  return x === y || (x.length > 20 && y.startsWith(x)) || (y.length > 20 && x.startsWith(y));
};

describe("the form library's files", () => {
  it.each(forms)("%s holds no script, value or personal detail", (form) => {
    const { html, expected } = load(form);
    expect(copyProblems(html)).toEqual([]);
    expect(form.startsWith(`${expected.ats}/`)).toBe(true);
    expect(form.split("/")[1]!.startsWith("imitation-")).toBe(expected.source === "imitation");
  });
});

describe.skipIf(!executablePath)("replaying the form library", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** Only the saved page itself is ever answered; every other request is cut. */
  const open = async (html: string, spy: boolean): Promise<Page> => {
    const page = await browser.newPage();
    if (spy) await page.addInitScript(SPY);
    await page.route("**/*", (r) => (r.request().isNavigationRequest() ? r.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : r.abort()));
    return page;
  };

  async function read(html: string, expected: ExpectedForm) {
    const page = await open(html, false);
    const result = await lookAtForm(page as unknown as PageLike, expected.url, { signal: new AbortController().signal, pollMs: 100, formWaitMs: 1500, settleMs: 50 });
    await page.close();
    return result;
  }

  async function fill(html: string, expected: ExpectedForm) {
    const page = await open(html, true);
    await page.goto(expected.url);
    const report: FillReportEntry[] = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: expected.url,
      signal: new AbortController().signal,
      profile: {
        fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}, settings),
        resume: { name: "zelda.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") },
      },
      report: (e) => void report.push(e),
    };
    const filler = fillerFor(expected.url);
    let end: StepResult | undefined;
    for await (const result of filler.run(ctx)) {
      if (result.kind === "CONTINUE") continue;
      end = result;
      break;
    }
    const after = (await filler.recheck?.(page, expected.url)) ?? [];
    const sent = await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent);
    await page.close();
    return { end, report, after, sent };
  }

  it("notices a press on Submit", async () => {
    const page = await open('<form><input><button>Submit application</button></form><button type="button">Send application</button>', true);
    await page.goto("https://careers.example.test/x");
    await page.click("text=Submit application");
    await page.click("text=Send application");
    expect(await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent)).toEqual(["click", "click"]);
    await page.close();
  });

  it.each(forms)("%s", async (form) => {
    const { html, expected } = load(form);
    /** Safety rules: fail for every form. */
    const broken: string[] = [];
    /** How well it did: fails only for a checked form. */
    const missed: string[] = [];

    const seen = (await read(html, expected)).questions;
    const found = new Set(seen.map(key));
    missed.push(...expected.fields.filter((f) => !found.has(key(f))).map((f) => `not read as expected: ${key(f)}`));

    const { end, report, after, sent } = await fill(html, expected);
    if (sent.length > 0) broken.push(`tried to send the form (${sent.join(", ")})`);
    if (end?.kind === "SUBMITTED") broken.push("said it was submitted");
    const handoff = end?.kind === "NEEDS_HUMAN" ? end : undefined;
    if (!handoff) broken.push("never handed over");
    if (handoff?.reason === "FINAL_REVIEW") {
      broken.push(...after.filter((f) => f.required && !f.filled).map((f) => `said ready with a required field empty: ${f.label}`));
      broken.push(...report.filter((e) => e.required && (e.outcome === "NEEDS_YOU" || e.outcome === "FAILED")).map((e) => `said ready with a field left to you: ${e.label}`));
    }
    for (const wrong of expected.wrong) {
      const values = [...report.filter((e) => same(e.label, wrong.label)).map((e) => e.value), ...after.filter((f) => same(f.label, wrong.label)).map((f) => f.value)];
      if (values.flat().some((v) => v?.toLowerCase().includes(wrong.value.toLowerCase()))) broken.push(`wrong answer "${wrong.value}" in ${wrong.label}`);
    }
    for (const field of expected.fields.filter((f) => f.required && !f.readOnly)) {
      const filled = after.some((f) => same(f.label, field.label) && f.filled);
      const reported = report.some((e) => same(e.label, field.label));
      if (!filled && !reported) missed.push(`required, neither filled nor left to you: ${field.label}`);
    }

    const readOnly = expected.fields.filter((f) => f.readOnly).length;
    if (readOnly > 0) console.info(`${form}: ${readOnly} custom dropdown(s) checked for reading only (a static copy cannot open them)`);
    if (!expected.reviewed && missed.length > 0) console.info(`${form} (not reviewed, not failing):\n  ${missed.join("\n  ")}`);
    expect(broken).toEqual([]);
    if (expected.reviewed) expect(missed).toEqual([]);
  }, 180_000);
});
