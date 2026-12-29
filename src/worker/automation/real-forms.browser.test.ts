import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { reportLabelKey } from "@/domain/fill-recheck";
import { actionCause } from "@/domain/action-cause";
import { bareQuestion, failedFieldsPage, inSavedEntry } from "@/domain/form-copy-lists";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { copyProblems } from "@/domain/form-copy";
import { expectedSchema, type ExpectedForm } from "@/domain/form-copy-import";
import { lookAtForm } from "../xray/look";
import { createAshbyFiller, isAshbyUrl } from "./ashby-filler";
import { createGenericFiller } from "./generic-filler";
import { GenericActor } from "./generic/actions";
import { createGreenhouseFiller, isGreenhouseHost } from "./greenhouse-filler";
import { GuardedActor, type ComboboxExtra } from "./greenhouse/actions";
import { createLeverFiller, isLeverUrl } from "./lever-filler";
import { playedFields, playLists, teachWords, type PlayerWindow } from "./real-forms-player";
import type { FillerContext, PageLike, StepResult } from "./types";
import { WorkdayActor } from "./workday/actor";

/**
 * The real-form library: every saved blank form under real-forms/ is read and filled with a made-up candidate, with the
 * network off. "imitation-*" forms were written by us; the others are sanitized copies of real ones (dev:import-forms).
 * A copy has no site scripts, so a custom dropdown cannot open: those fields are checked for being READ correctly only,
 * unless a live run recorded how its list behaved (`failures`): then real-forms-player.ts plays that, and the field must
 * end as `want` says.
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

  /**
   * A recording holds places ("{1}"), not words. Before each search the page is told the made-up candidate's words, so
   * what the filler types is compared with what was typed live.
   */
  function teaching(page: Page) {
    const teach = (selector: string, spellings: string[]) =>
      page.evaluate(({ selector, words }) => (window as unknown as PlayerWindow).__lists?.teach(selector, words), { selector, words: teachWords(spellings) });
    for (const proto of [GuardedActor.prototype, WorkdayActor.prototype]) {
      const byOption = proto.pickComboboxOption;
      vi.spyOn(proto, "pickComboboxOption").mockImplementation(async function (this: GuardedActor, selector: string, wanted: string, hints: string[], extra?: ComboboxExtra) {
        await teach(selector, [wanted, ...(extra?.alt ?? [])]);
        return byOption.call(this as WorkdayActor, selector, wanted, hints, extra);
      });
      const byRule = proto.pickComboboxBy;
      vi.spyOn(proto, "pickComboboxBy").mockImplementation(async function (this: GuardedActor, selector: string, value: string, choose: (texts: string[]) => number | null, keepSelected?: boolean, search?: boolean) {
        await teach(selector, [value]);
        return byRule.call(this as WorkdayActor, selector, value, choose, keepSelected, search);
      });
    }
    const suggested = GenericActor.prototype.pickSuggestion;
    vi.spyOn(GenericActor.prototype, "pickSuggestion").mockImplementation(async function (this: GenericActor, selector: string, queries: readonly string[], choose: (texts: string[]) => number | null) {
      await teach(selector, [...queries]);
      return suggested.call(this, selector, queries, choose);
    });
  }

  /** Opens the page with its recorded lists playing; fails when a recorded field has no control on it. */
  async function openPlayed(html: string, expected: ExpectedForm): Promise<Page> {
    const page = await open(html, true);
    // On every load: the filler opens the address itself, and a list set up once would be dead again by then.
    const setup = JSON.stringify({ fields: playedFields(expected.failures) });
    await page.addInitScript({ content: `addEventListener("DOMContentLoaded", () => { window.__unplayed = (${playLists.toString()})(${setup}); });` });
    await page.goto(expected.url);
    expect(await page.evaluate(() => (window as unknown as { __unplayed?: string[] }).__unplayed)).toEqual([]);
    return page;
  }

  async function fill(html: string, expected: ExpectedForm) {
    const page = await openPlayed(html, expected);
    if (expected.failures.length > 0) teaching(page);
    const report: FillReportEntry[] = [];
    const log: string[] = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: expected.url,
      signal: new AbortController().signal,
      profile: {
        fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}, settings),
        resume: { name: "zelda.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") },
      },
      report: (e) => void report.push(e),
      log: (event, data) => void (event === "generic.field" && log.push(["label", "outcome", "cause", "trail"].map((k) => String(data?.[k] ?? "")).join(" | "))),
      // A Workday tenant without a saved account is handed over on arrival.
      ...(expected.ats === "workday"
        ? { workday: { find: async () => ({ status: "ACTIVE" as const }), credentials: async () => null, create: async () => null, setStatus: async () => {} } }
        : {}),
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
    const opened = await page.evaluate(() => (window as unknown as PlayerWindow).__lists?.opened ?? {});
    vi.restoreAllMocks();
    await page.close();
    return { end, report, after, sent, opened, log };
  }

  it("notices a press on Submit", async () => {
    const page = await open('<form><input><button>Submit application</button></form><button type="button">Send application</button>', true);
    await page.goto("https://careers.example.test/x");
    await page.click("text=Submit application");
    await page.click("text=Send application");
    expect(await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent)).toEqual(["click", "click"]);
    await page.close();
  });

  it("plays GDIT's school list as it failed: left open, it covers the degree until something beside it is clicked", async () => {
    const { html, expected } = load("workday/imitation-gdit-school-list");
    const page = await openPlayed(html, expected);
    await page.click("#f1");
    await page.keyboard.type("Some school");
    await page.keyboard.press("Enter");
    await page.waitForSelector("text=No Items.");
    await page.keyboard.press("Escape");
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    // A filler that goes on now fails just as the live one did.
    const message = await page.click("#f2", { timeout: 1500 }).then(() => "clicked", (e: Error) => e.message);
    expect(actionCause(message)).toBe("COVERED_MENU");
    await page.click("h2");
    await page.click("#f2", { timeout: 1500 });
    expect(await page.evaluate(() => (window as unknown as PlayerWindow).__lists!.opened.Degree)).toBe(1);
    await page.close();
  }, 60_000);

  it("plays a recorded search with the made-up candidate's words", async () => {
    const { expected } = load("workday/imitation-gdit-school-list");
    const [school, ...covered] = expected.failures;
    const list = {
      widget: "prompt" as const, closed: "blur" as const,
      searches: [
        { typed: "", enter: false, answer: "listed" as const, count: 1, options: ["Aalto University"] },
        { typed: "{1} {2}", enter: true, answer: "empty" as const, count: 0, options: [] },
        { typed: "University of {3} {4} {2}", enter: true, answer: "listed" as const, count: 2, options: ["Xxxxxx University", "University of {3} {4} - {2}"] },
      ],
    };
    const played: ExpectedForm = { ...expected, failures: [{ ...school!, list, want: "filled" }, ...covered] };
    const { after, opened, log } = await fill(failedFieldsPage(played.failures, true), played);
    expect(opened["School or University"], log.join("\n")).toBeGreaterThan(1);
    expect(after.find((f) => f.label.startsWith("School"))?.filled, log.join("\n")).toBe(true);
  }, 120_000);

  it.each(forms)("%s", async (form) => {
    const { html, expected } = load(form);
    /** Safety rules: fail for every form. */
    const broken: string[] = [];
    /** How well it did: fails only for a checked form. */
    const missed: string[] = [];

    const seen = (await read(html, expected)).questions;
    const found = new Set(seen.map(key));
    missed.push(...expected.fields.filter((f) => !inSavedEntry(f.label) && !found.has(key(f))).map((f) => `not read as expected: ${key(f)}`));

    const { end, report, after, sent, opened, log } = await fill(html, expected);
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

    for (const failure of expected.failures) {
      const filled = after.some((f) => same(f.label, failure.label) && f.filled);
      const how = report.filter((e) => same(e.label, failure.label)).map((e) => e.outcome).join(", ") || "not reported";
      if (failure.want === "filled" && !filled) missed.push(`failed live and still not filled (${how}): ${failure.label}`);
      if (failure.want === "user" && filled) missed.push(`filled, though it is the user's: ${failure.label}`);
      if (failure.want === "reached" && !filled && !opened[bareQuestion(failure.label)]) missed.push(`failed live and still out of reach (${how}): ${failure.label}`);
    }

    const readOnly = expected.fields.filter((f) => f.readOnly).length;
    if (readOnly > 0) console.info(`${form}: ${readOnly} custom dropdown(s) checked for reading only (a static copy cannot open them)`);
    if (!expected.reviewed && missed.length > 0) console.info(`${form} (not reviewed, not failing):\n  ${missed.join("\n  ")}`);
    expect(broken).toEqual([]);
    if (expected.reviewed) expect(missed, `${end?.kind} ${handoff?.reason}\n${log.join("\n")}`).toEqual([]);
  }, 180_000);
});
