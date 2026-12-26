import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "@/domain/candidate-answers";
import type { EeoAnswers } from "@/domain/eeo-mapping";
import type { FillReportEntry } from "@/domain/fill-report";
import { createGenericFiller } from "../generic-filler";
import { installNameShim } from "../greenhouse-filler";
import type { FillerContext, PageLike, StepResult } from "../types";
import { installDom } from "./dom";
import { pageScanSchema, scanPage } from "./scan";

/** Imitations of markup copied from real application pages, on a real Chrome DOM. No network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const URL_ = "https://careers.example.test/apply";
const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [], education: [],
});
const common = {
  authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false, residenceState: null, referralSource: "Online Job Board", pronouns: null,
  previouslyEmployedAtEmployer: false, inOfficeOk: null, is18OrOlder: true, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [],
  openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null,
  referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: true, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
};
const answers: CandidateAnswers = { ...buildCandidateAnswers(resume, {}, common), addressLine1: "12 Sample Street" };
const fast = { settlePauseMs: 0, parsePauseMs: 50, pollMs: 50, formWaitMs: 800, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 500, optionWaitMs: 600, fieldTimeoutMs: 3000 };

const BASE = `<label for="first">First name *</label><input id="first"><br><label for="mail">Email *</label><input id="mail" type="email"><br>`;
const form = (body: string, extra = "") =>
  `<!doctype html><title>Apply</title><meta charset="utf-8"><main><form onsubmit="window.sent = (window.sent || 0) + 1; return false">${BASE}${body}<br><button type="submit">Submit application</button></form></main>${extra}`;

// Oracle Recruiting Cloud.
const ORACLE = `<style>.input-row__hidden-control{position:absolute;width:0;height:0;opacity:0;margin:0;border:0;padding:0}.apply-flow-input-checkbox__button{display:inline-block;width:20px;height:20px;border:1px solid}</style>
<label class="input-row legal-disclaimer-container" for="legal-disclaimer-checkbox"> <input type="checkbox" class="input-row__hidden-control" id="legal-disclaimer-checkbox" aria-labelledby="legal-disclaimer-checkbox-label" required> <span class="apply-flow-input-checkbox" id="legal-disclaimer-checkbox-label"><span class="apply-flow-input-checkbox__button"></span><span class="apply-flow-input-checkbox__label apply-flow-input-checkbox__label--required">I have read the <a href="#" onclick="window.linked = 1">Important Privacy Information</a></span></span></label>`;

// Pinpoint "pretty checkbox": the see-through input lies on top of its own label.
const PINPOINT = `<style>.pretty{position:relative;width:446px;height:24px}.pretty input{position:absolute;opacity:0;z-index:2;width:446px;height:24px;top:0;left:0;margin:0}.pretty .state label{display:block;width:446px;height:24px}</style>
<div class="pretty p-icon p-smooth"><input type="hidden" name="application[process]" value="0"><input required type="checkbox" id="application_process_information"> <div class="state p-primary"><i class="icon fa fa-check"></i><label for="application_process_information">(Required) Allow us to process your personal information. *</label></div></div>`;

// Rippling: the combobox sits many bare wrappers below the question.
const question = (q: string, n: number) => `<div><p>${q}<div></div></p><div data-testid="field"><div><div data-testid="customQuestions.q${n}"><div data-testid="select-controller"><div class="c"><div id="field-${n}" role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded="false" aria-label="Select" aria-required="true" tabindex="0"><p>Select</p></div><span data-icon="CARET_DOWN" aria-hidden="true">v</span></div></div></div></div><div data-testid="screen-reader-only" id="form-field-tip-${n}"></div></div></div>`;
const eeoSelect = (label: string, n: number) => `<div><div id="field-${n}-label">${label}</div><div class="c"><div id="field-${n}" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="field-${n}-label" tabindex="0"><p>Select</p></div></div></div>`;
const RIPPLING = question("Are you legally authorized to work in the United States?", 59) + question("Will you now or in the future require sponsorship for employment visa status?", 60) +
  `<h2>Voluntary Self-Identification</h2>` + eeoSelect("Gender", 78) + eeoSelect("Hispanic/Latino", 79) + eeoSelect("Veteran", 80);
const RIPPLING_JS = `<div id="portal"></div><script>
const LISTS = { 59: ['Yes','No'], 60: ['Yes','No'], 78: ['Male','Female','Non-binary','Choose not to disclose'], 79: ['Yes','No','Choose not to disclose'], 80: ['I am a veteran','I am not a veteran','Choose not to disclose'] };
window.picked = {};
for (const box of document.querySelectorAll('[role="combobox"]')) box.addEventListener('click', () => {
  const n = box.id.slice(6), portal = document.getElementById('portal');
  const open = document.getElementById('field-' + n + '-list');
  portal.innerHTML = ''; box.setAttribute('aria-expanded', 'false');
  if (open) return;
  box.setAttribute('aria-controls', 'field-' + n + '-list'); box.setAttribute('aria-expanded', 'true');
  portal.innerHTML = '<ul id="field-' + n + '-list" role="listbox">' + LISTS[n].map((o, i) => '<li id="field-' + n + '-list-option-' + i + '" role="option"><div data-testid="menuListLabel"><p>' + o + '</p></div></li>').join('') + '</ul>';
  portal.querySelectorAll('li').forEach((li, i) => li.addEventListener('click', () => { window.picked[n] = LISTS[n][i]; box.innerHTML = '<p>' + LISTS[n][i] + '</p>'; portal.innerHTML = ''; box.setAttribute('aria-expanded', 'false'); }));
});
</script>`;

// UK-style address fields that are swapped for US ones when the country is chosen.
const COUNTRY = `<label for="country">Country *</label><select id="country" required><option value="">Select...</option><option>United Kingdom</option><option>United States</option></select>`;
const UK = `<div id="addr"><label for="a1">Address Line 1 *</label><input id="a1" required><br><label for="town">Town *</label><input id="town" required><br><label for="pc">Postcode *</label><input id="pc" required></div>`;
const SWAP_JS = `<script>document.getElementById('country').addEventListener('change', () => {
  document.getElementById('addr').innerHTML = '<label for="st">Street Address *</label><input id="st" required><br><label for="ci">City *</label><input id="ci" required><br><label for="zp">Zipcode *</label><input id="zp" required>';
});</script>`;

// Paylocity: a street box with suggestions, none of them ours, over an optional radio group.
const radios = ["Online Job Board", "Employee", "Other"].map((v, i) => `<label id="howDidYouHearAboutUs-${i}" style="display:block"><div><div><input type="radio" name="info.howDidYouHearAboutUs" value="${v}" label="${v}"></div><div>${v}</div></div></label>`).join("");
const PAYLOCITY = `<label for="public-site-address-address-1"><span>Address Line 1</span></label><div style="position:relative"><input id="public-site-address-address-1" aria-autocomplete="list" aria-controls="address-list" autocomplete="off" required>
<ul id="address-list" role="listbox" style="display:none;position:absolute;z-index:5;background:#fff;width:600px;height:200px;margin:0"></ul></div>
<fieldset><legend>How did you hear about us</legend>${radios}</fieldset>`;
const paylocityJs = (strict: boolean) => `<script>
const input = document.getElementById('public-site-address-address-1'), list = document.getElementById('address-list');
window.chosen = 0;
const show = () => { list.innerHTML = '<li role="option">99 Different Avenue, Elsewhere, TX</li>'; list.style.display = 'block'; list.firstChild.onclick = () => { window.chosen++; input.value = '99 Different Avenue'; }; };
input.addEventListener('input', show); input.addEventListener('click', show); input.addEventListener('focus', show);
input.addEventListener('blur', () => { list.style.display = 'none'; ${strict ? "if (input.value) { input.setAttribute('aria-invalid', 'true'); }" : ""} });
</script>`;

describe.skipIf(!executablePath)("real-page markup", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  const open = async (html: string): Promise<Page> => {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
    return page;
  };
  const scanOf = async (page: Page) => {
    await page.evaluate(installNameShim);
    await page.evaluate(installDom);
    return pageScanSchema.parse(await page.evaluate(scanPage, { tag: true, max: 250, maxControls: 120 }));
  };
  /** Runs to the first handoff. */
  async function run(page: Page, more: Partial<FillerContext> = {}, mine: CandidateAnswers = answers) {
    const report: FillReportEntry[] = [];
    const events: Array<Record<string, unknown>> = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: URL_,
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: mine, resume: null },
      report: (e) => void report.push(e),
      log: (event, data) => void events.push({ event, ...data }),
      ...more,
    };
    let handoff: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      handoff = result;
      break;
    }
    expect(await page.evaluate(() => (window as { sent?: number }).sent ?? 0)).toBe(0);
    const log = events.filter((e) => e.event === "generic.field").map((e) => `${String(e.label)} | ${String(e.outcome)}`).join("\n");
    return { handoff, report, log };
  }
  const entry = (report: FillReportEntry[], label: RegExp) => report.filter((e) => label.test(e.label));

  it("ticks an Oracle drawn checkbox without touching its link", async () => {
    const page = await open(form(ORACLE));
    const { handoff, log } = await run(page);
    expect(await page.isChecked("#legal-disclaimer-checkbox"), log).toBe(true);
    expect(await page.evaluate(() => (window as { linked?: number }).linked ?? 0)).toBe(0);
    expect(handoff?.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  }, 60_000);

  it("leaves the Oracle box alone without the acknowledgment opt-in", async () => {
    const page = await open(form(ORACLE));
    await run(page, {}, { ...answers, autoAcknowledge: undefined });
    expect(await page.isChecked("#legal-disclaimer-checkbox")).toBe(false);
    await page.close();
  }, 60_000);

  it("ticks a Pinpoint box whose see-through input covers its label", async () => {
    const page = await open(form(PINPOINT));
    const { handoff, log } = await run(page);
    expect(await page.isChecked("#application_process_information"), log).toBe(true);
    expect(handoff?.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  }, 60_000);

  it("keeps one label for a box after its validation message appears", async () => {
    const page = await open(form(ORACLE));
    await page.goto(URL_);
    const labels = async () => (await scanOf(page)).fields.filter((f) => f.kind === "checkbox").map((f) => f.label);
    const before = await labels();
    await page.evaluate(() => {
      const box = document.getElementById("legal-disclaimer-checkbox")!;
      box.setAttribute("aria-invalid", "true");
      box.setAttribute("aria-describedby", "err");
      document.getElementById("legal-disclaimer-checkbox-label")!.insertAdjacentHTML("beforeend", '<span id="err" class="input-row__validation" aria-live="assertive">You need to agree to the terms and conditions.</span>');
    });
    expect(await labels()).toEqual(before);
    expect(before).toEqual(["I have read the Important Privacy Information"]);
    await page.close();
  }, 60_000);

  it("never takes punctuation for a label", async () => {
    const page = await open(`<form>
      <div><input type="checkbox" required id="a"><label for="a">*</label> <span>I agree to the handling of my application.</span></div>
      <div><input type="checkbox" required id="b"><label for="b">*</label></div>
      <div><label for="c">*</label><input id="c" required></div></form>`);
    await page.goto(URL_);
    const { fields } = await scanOf(page);
    expect(fields.map((f) => [f.label, f.required])).toEqual([
      ["I agree to the handling of my application.", true],
      ["Unlabelled field 1 on this page", true],
      ["Unlabelled field 2 on this page", true],
    ]);
    await page.close();
  }, 60_000);

  it("names Rippling selects by their question and answers them, declines included", async () => {
    const page = await open(form(RIPPLING, RIPPLING_JS));
    const eeo: EeoAnswers = { gender: "Female", hispanicLatino: "DECLINE", raceEthnicity: "DECLINE", veteranStatus: "DECLINE", disabilityStatus: "DECLINE" };
    const { handoff, log } = await run(page, { eeo });
    expect(await page.evaluate(() => (window as unknown as { picked: unknown }).picked), log).toEqual({
      59: "Yes", 60: "No", 78: "Female", 79: "Choose not to disclose", 80: "Choose not to disclose",
    });
    expect(handoff?.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  }, 90_000);

  it("does not let a climb through bare wrappers take another field's text", async () => {
    const page = await open(`<form><div><p>First question</p><div><div><div><div><div><input></div></div></div></div></div></div>
      <div><div><div><div><div><div><input></div></div></div></div></div></div></form>`);
    await page.goto(URL_);
    expect((await scanOf(page)).fields.map((f) => f.label)).toEqual(["First question", "Unlabelled field 1 on this page"]);
    await page.close();
  }, 60_000);

  for (const [name, body] of [["before", COUNTRY + UK], ["after", UK + COUNTRY]] as const) {
    it(`drops address fields that the country (${name} them) swaps out, and fills the new ones`, async () => {
      const page = await open(form(body, SWAP_JS));
      const { handoff, report, log } = await run(page);
      expect(await page.inputValue("#st"), log).toBe("12 Sample Street");
      expect(await page.inputValue("#ci")).toBe("Wilmington");
      expect(await page.inputValue("#zp"), log).toBe("28403");
      expect(entry(report, /^(Address Line 1|Town|Postcode)/), log).toEqual([]);
      expect(handoff?.reason, log).toBe("FINAL_REVIEW");
      await page.close();
    }, 60_000);
  }

  it("does not lose a field that is only hidden for a moment", async () => {
    const page = await open(form(COUNTRY + `<div id="addr"><label for="ci">City *</label><input id="ci" required></div>`,
      `<script>document.getElementById('country').addEventListener('change', () => { const a = document.getElementById('addr'); a.style.display = 'none'; setTimeout(() => { a.style.display = 'block'; }, 25); });</script>`));
    const { handoff, log } = await run(page);
    expect(await page.inputValue("#ci"), log).toBe("Wilmington");
    expect(handoff?.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  }, 60_000);

  it("keeps the typed street when no suggestion matches, and closes the list", async () => {
    const page = await open(form(PAYLOCITY, paylocityJs(false)));
    const { handoff, report, log } = await run(page);
    expect(await page.inputValue("#public-site-address-address-1"), log).toBe("12 Sample Street");
    expect(await page.evaluate(() => (window as unknown as { chosen: number }).chosen)).toBe(0);
    expect(await page.isChecked('input[value="Online Job Board"]'), log).toBe(true);
    expect(entry(report, /Address Line 1/).map((e) => e.value)).toEqual(["***"]);
    expect(log).not.toContain("Sample Street");
    expect(handoff?.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  }, 60_000);

  it("leaves a street the site objects to with the user", async () => {
    const page = await open(form(PAYLOCITY, paylocityJs(true)));
    const { handoff, report } = await run(page);
    expect(await page.inputValue("#public-site-address-address-1")).toBe("");
    expect(entry(report, /Address Line 1/).map((e) => e.outcome)).toEqual(["FAILED"]);
    expect(handoff?.reason).not.toBe(undefined);
    await page.close();
  }, 60_000);

  const SOURCES = ["Career Fair", "Circa", "College/University", "Corporate Website", "Employee Referral", "Glassdoor", "Indeed", "LinkedIn", "Search Firm/Agency", "Unsolicited"];
  const SOURCE_BOX = `<label for="src">How did you hear about us? *</label><div class="select__control"><input id="src" role="combobox" aria-controls="src-list" aria-required="true" autocomplete="off"><span class="single-value" hidden></span></div><ul id="src-list" role="listbox" hidden></ul>`;
  const SOURCE_JS = `<script>const i = document.getElementById('src'), l = document.getElementById('src-list'), one = document.querySelector('.single-value');
  const draw = () => { l.hidden = false; l.innerHTML = ''; for (const o of ${JSON.stringify(SOURCES)}.filter((x) => x.toLowerCase().includes(i.value.toLowerCase()))) { const li = document.createElement('li'); li.setAttribute('role','option'); li.textContent = o; li.onclick = () => { one.textContent = o; one.hidden = false; i.value = ''; l.hidden = true; window.source = o; }; l.appendChild(li); } };
  i.addEventListener('click', draw); i.addEventListener('input', draw); i.addEventListener('blur', () => setTimeout(() => { l.hidden = true; }, 50));</script>`;
  const picked = (page: Page) => page.evaluate(() => (window as { source?: string }).source ?? "");

  it("falls back to where the job was really found, flagged to check", async () => {
    const page = await open(form(SOURCE_BOX, SOURCE_JS));
    const { report, log } = await run(page, {}, { ...answers, referralSource: "Handshake", jobOrigin: "company_site" });
    expect(await picked(page), log).toBe("Corporate Website");
    expect(entry(report, /hear about/).map((e) => e.flag)).toEqual(["check"]);
    await page.close();
  }, 60_000);

  it("leaves the source to the user when the job board it came from is not offered", async () => {
    const page = await open(form(SOURCE_BOX, SOURCE_JS));
    await run(page, {}, { ...answers, referralSource: "Handshake", jobOrigin: "job_board" });
    expect(await picked(page)).toBe("");
    await page.close();
  }, 60_000);
});
