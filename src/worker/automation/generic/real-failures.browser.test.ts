import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema, setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { createGenericFiller } from "../generic-filler";
import type { FillerContext, PageLike, StepResult } from "../types";

/** Imitations of the markup of real failed runs, on a real Chrome DOM. No network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [{ company: "Initech", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [],
});
const common = {
  authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false, residenceState: "North Carolina", referralSource: "Online Job Board", pronouns: null,
  previouslyEmployedAtEmployer: false, inOfficeOk: null, is18OrOlder: true, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [],
  openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null,
  referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: true, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
};
const answers: CandidateAnswers = {
  ...buildCandidateAnswers(resume, {}, common),
  setup: setupFactsSchema.parse({ travelPercent: 25, relativesAtEmployers: false }),
  clearanceLevel: "none",
  salaryMin: 80000,
};
const fast = { settlePauseMs: 0, parsePauseMs: 50, pollMs: 50, formWaitMs: 800, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 500, optionWaitMs: 600, fieldTimeoutMs: 3000 };
const file = { name: "Zelda_Quimby.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 test") };

const COUNT = `<script>for (const e of ['submit']) document.addEventListener(e, (ev) => { ev.preventDefault(); sessionStorage.sent = 1; });
document.addEventListener('click', (ev) => { const b = ev.target.closest('button, a'); if (b && /submit application|clear form|^cancel$|consent|decline|accept/i.test(b.textContent)) sessionStorage.bad = b.textContent; });</script>`;
const doc = (body: string) => `<!doctype html><title>Careers</title><meta charset="utf-8">${COUNT}${body}`;

// Eightfold (Lockheed Martin): the welcome overlay, the posting's own "AI match" upload, the one-page form.
const OVERLAY_CSS = `<style>.modalOverlay{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:1000}.modalBox{margin:80px auto;width:420px;background:#fff;padding:20px}</style>`;
const welcome = `${OVERLAY_CSS}<div id="welcomeModal" class="modalOverlay" role="dialog" aria-modal="true" aria-labelledby="welcomeModalTitle"><div class="modalBox"><button class="modalClose" aria-label="Close welcome message" onclick="document.getElementById('welcomeModal').remove()">×</button><h3 id="welcomeModalTitle" class="modalTitle">Welcome to the new Lockheed Martin Careers Site!</h3><p id="welcomeModalMsg" class="modalMsg">Our new careers experience is here.</p></div></div>`;
const POSTING = doc(`<main><h1>Software Engineer</h1><a href="/careers/apply?pid=996476225665" aria-disabled="false">Apply Now</a>
<div class="match"><p>Use AI to find out how well you match with this job</p><label class="btn">Upload resume<input type="file" id="match" style="display:none" onchange="sessionStorage.match = 1"></label></div><p>About the role.</p></main>${welcome}`);
const combo = (n: number, id: string, label: string, options: string[]) =>
  `<label id="Application_Questions_${id}_label">${label}</label><div id="dropdown-${n}reference"><div><div><div><input aria-controls="list-${n}" aria-expanded="false" aria-labelledby="Application_Questions_${id}_label" aria-required="${label.includes("*")}" role="combobox" aria-disabled="false" id="input-${n}" data-options="${options.join("|")}" placeholder="Select" type="text" value=""><div><div></div><button aria-hidden="true" tabindex="-1" type="button"><span></span></button></div></div></div></div></div>`;
const COMBO_JS = `<div id="portal"></div><script>
for (const input of document.querySelectorAll('input[role="combobox"]')) {
  const n = input.id.slice(6), options = input.dataset.options.split('|');
  const close = () => { document.getElementById('list-' + n)?.remove(); input.setAttribute('aria-expanded', 'false'); };
  const open = () => {
    for (const l of document.querySelectorAll('ul[role="listbox"]')) l.remove();
    const ul = document.createElement('ul'); ul.id = 'list-' + n; ul.setAttribute('role', 'listbox');
    const q = input.dataset.chosen === input.value ? '' : input.value.toLowerCase();
    options.filter((o) => o.toLowerCase().includes(q)).forEach((o, i) => {
      const li = document.createElement('li'); li.setAttribute('role', 'presentation');
      li.innerHTML = '<button tabindex="0" type="button" id="list-' + n + '-option-' + i + '" title="' + o + '" aria-selected="false" role="option"><span>' + o + '</span></button>';
      li.firstChild.addEventListener('mousedown', (e) => e.preventDefault());
      li.firstChild.addEventListener('click', () => { input.value = o; input.dataset.chosen = o; close(); });
      ul.appendChild(li);
    });
    input.after(ul); input.setAttribute('aria-expanded', 'true');
  };
  input.addEventListener('click', open); input.addEventListener('input', open);
  input.addEventListener('blur', () => setTimeout(() => { if (input.value !== input.dataset.chosen) input.value = input.dataset.chosen || ''; close(); }, 100));
}</script>`;
const APPLY = doc(`<main><form><label for="cv">Resume*</label><input type="file" id="cv" required><br>
<label for="fn">First Name*</label><input id="fn" required><br><label for="ln">Last Name*</label><input id="ln" required><br><label for="em">Email*</label><input id="em" type="email" required><br><label for="ph">Phone number*</label><input id="ph" type="tel" required><br>
${combo(1, "q_source", "How did you hear about this position?*", ["Company Website", "Online Job Board", "Employee"])}
${combo(2, "q_age", "Are you 16 years or older?*", ["Yes", "No"])}
${combo(3, "q_auth", "Are you legally authorized to work in the country of the job for which you are applying?*", ["Yes", "No"])}
${combo(4, "q_visa", "Will you require sponsorship for an employment Visa?*", ["Yes", "No"])}
${combo(5, "q_status", "If yes, please indicate Visa status*", ["H-1B", "F-1 OPT", "TN"])}
${combo(6, "q_clear", "Security Clearance - Active*", ["None", "Secret", "Top Secret"])}
${combo(7, "q_mil", "Military Branch*", ["Army", "Navy", "Not applicable"])}
</form><div class="bar"><button type="button">Cancel</button><button type="button">Clear form</button><button type="submit">Submit application</button></div></main>${COMBO_JS}${welcome}`);

// ADP: a privacy notice. Neither button is ever touched.
const ADP = doc(`${OVERLAY_CSS}<main><form><label for="fn">First Name*</label><input id="fn" required><label for="em">Email*</label><input id="em" type="email" required></form></main>
<div class="modalOverlay" role="dialog" aria-modal="true"><div class="modalBox"><h3>Privacy Policy</h3><p>Please read our privacy policy.</p><button type="button">Consent &amp; Continue</button><button type="button">Decline &amp; Close</button><button type="button" aria-label="Close">×</button></div></div>`);

// ADP Workforce Now: Apply opens a privacy notice made of web components; a cookie bar, a talent button, a Sign In menu link.
const sdf = (inner: boolean) => `<script>customElements.define('sdf-button', class extends HTMLElement { connectedCallback() {
  if (this.shadowRoot) return; const root = this.attachShadow({ mode: 'open' });
  root.innerHTML = ${inner ? `'<button type="button"><slot></slot></button>'` : `'<style>:host{display:inline-block;padding:8px;border:1px solid #000;cursor:pointer}</style><span><slot></slot></span>'`};
} });</script>`;
const adpPage = (notice: string, inner = true) => `<!doctype html><title>Recruitment</title><meta charset="utf-8">${OVERLAY_CSS}
<nav><ul><li><a href="#signin">Sign In</a></li></ul></nav><main><h1>Software Developer</h1><button id="recruitment_jobDescription_apply" type="button" class="job-description-apply-item vdl-button"><span class="vdl-button__container">Apply</span></button>
<button type="button" onclick="sessionStorage.talent = 1">Join Our Talent Community</button><p>About the role.</p></main>
<div class="cookie-bar" style="position:fixed;bottom:0;left:0;right:0">To manage your preferences, <a href="#prefs">click here</a> <button type="button" aria-label="Close" onclick="this.parentElement.remove()">×</button></div>
<template id="notice"><div class="modalOverlay" role="dialog" aria-modal="true"><div class="modalBox"><h3>Privacy Policy</h3><p>${notice} <a href="/privacy">Privacy Policy</a>.</p>
<sdf-button onclick="sessionStorage.consent = (Number(sessionStorage.consent) || 0) + 1; agreed()">Consent &amp; Continue</sdf-button> <sdf-button onclick="sessionStorage.declined = 1">Decline &amp; Close</sdf-button></div></div></template>
<template id="form"><form><h2>Your information</h2><label for="fn">First Name*</label><input id="fn" required><label for="ln">Last Name*</label><input id="ln" required><label for="em">Email*</label><input id="em" type="email" required><button type="submit">Submit application</button></form></template>
${sdf(inner)}<script>
document.getElementById('recruitment_jobDescription_apply').onclick = () => document.body.appendChild(document.getElementById('notice').content.cloneNode(true));
function agreed() { document.querySelector('.modalOverlay').remove(); document.querySelector('main').replaceChildren(document.getElementById('form').content.cloneNode(true)); }
</script>`;
const NOTICE = "Certain jurisdictions require notice of how we use and protect your personal information. For more information, please read our";

// Paylocity: the parser upload beside the real one.
const PAYLOCITY = doc(`<main><form><section><h2>Upload your resume and we'll automatically fill out your application</h2><label for="parse">Upload your resume and we'll automatically fill out your application *</label><input type="file" id="parse" required></section>
<section><label for="first">First name *</label><input id="first" required><label for="mail">Email *</label><input id="mail" type="email" required><label for="cv">Resume *</label><input type="file" id="cv" required></section><button type="submit">Submit application</button></form></main>`);

// Workday: dropdown buttons whose options are sentences.
const dropdown = (id: string, label: string, options: string[]) =>
  `<div data-automation-id="formField-${id}"><label for="${id}">${label}<abbr title="required">*</abbr></label><button type="button" id="${id}" aria-haspopup="listbox" data-options="${options.join("|")}" aria-label="${label} Select One Required">Select One</button></div>`;
const WD_JS = `<script>
const closeLists = () => document.querySelectorAll('[data-popup]').forEach((n) => n.remove());
document.addEventListener('click', (e) => {
  const button = e.target.closest('button[aria-haspopup="listbox"]');
  if (!button) return;
  const open = document.querySelector('[data-popup="' + button.id + '"]');
  closeLists();
  if (open) return;
  const list = document.createElement('ul'); list.setAttribute('role', 'listbox'); list.dataset.popup = button.id; list.id = 'list-' + button.id;
  button.setAttribute('aria-controls', list.id);
  for (const o of button.dataset.options.split('|')) { const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = o; li.onclick = () => { button.textContent = o; closeLists(); }; list.appendChild(li); }
  document.body.appendChild(list);
});</script>`;
const WORKDAY = doc(`<main><h2>Application Questions</h2>
${dropdown("travel", "Are you willing to travel?", ["Yes, up to 25% of the time", "Yes, up to 50% of the time", "No, I am not willing to travel"])}
${dropdown("md", "Are you a resident of the state of Maryland?", ["Yes - I live in Maryland", "No - I do not live in Maryland"])}
${dropdown("contractor", "Are you currently providing services to any GDIT entity as an independent contractor or contract labor, and/or do you have an active @gdit.com email?", ["Yes, I am currently", "No, I am not"])}
${dropdown("rel", "Do you have any relatives or individuals with whom you have a close personal relationship employed by GDIT? *This includes, but is not limited to: spouse, parent, child, sibling, in-law, grandparent, cousin, domestic partner, or anyone residing in your household.", ["Yes", "No"])}
${dropdown("gd", 'Are you currently or formerly employed by a General Dynamics company? If yes, please select the most recent General Dynamics company. If no, select "none."', ["None", "Gulfstream", "General Dynamics Mission Systems"])}
${dropdown("range", "What is your desired salary range?", ["$50,000 - $74,999", "$75,000 - $99,999", "$100,000 or more"])}
${dropdown("clear", "What is your current, highest level of security clearance obtained?", ["None", "Secret", "Top Secret"])}
</main>${WD_JS}`);

// ADP: the phone box starts with the dial code its flag picker put there; the star is drawn beside the label.
const adpPhone = (accepts: number) => doc(`<style>.req{color:red}</style><main><form onsubmit="return false">
<label for="fn">First Name*</label><input id="fn" required><label for="em">Email*</label><input id="em" type="email" required>
<div><div><label for="ph">Mobile Number</label><span class="req">*</span></div><div><button type="button" aria-label="Country" aria-haspopup="listbox">US</button><input id="ph" type="tel" value="+1"></div><div id="err" role="alert"></div></div>
<button type="button" id="go">Continue</button></form></main><script>
let presses = 0;
document.getElementById('go').onclick = () => {
  presses += 1; sessionStorage.presses = presses;
  const ph = document.getElementById('ph');
  if (ph.value.replace(/\\D/g, '').length === 11 && presses >= ${accepts}) { document.querySelector('main').innerHTML = '<h2>Review</h2><label for="note">Note</label><input id="note"><button type="submit">Submit application</button>'; sessionStorage.phone = ph.value; return; }
  ph.setAttribute('aria-invalid', 'true'); document.getElementById('err').textContent = 'Mobile Number is required.';
};</script>`);

// Oracle Recruiting: comboboxes whose grid of suggestions arrives from the server a while after typing.
const oracle = (rows: Record<string, string[]>) => doc(`<main><form>
${Object.keys(rows).map((id) => `<label for="${id}">${id === "zip" ? "Zip Code" : id === "street" ? "Address Line 1" : "Degree"} *</label><input id="${id}" role="combobox" class="cx-select-input" aria-required="true" aria-expanded="false" aria-autocomplete="list" aria-controls="${id}-grid" type="text"><div id="${id}-grid" role="grid"></div>`).join("")}
</form></main><script>
const ROWS = ${JSON.stringify(rows)};
for (const id of Object.keys(ROWS)) {
  const input = document.getElementById(id), grid = document.getElementById(id + '-grid');
  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer); grid.replaceChildren();
    if (!input.value) return;
    timer = setTimeout(() => {
      input.setAttribute('aria-expanded', 'true');
      for (const text of ROWS[id].filter((t) => t.toLowerCase().startsWith(input.value.toLowerCase().slice(0, 4)))) {
        const row = document.createElement('div'); row.setAttribute('role', 'row');
        const cell = document.createElement('div'); cell.setAttribute('role', 'gridcell'); cell.textContent = text; row.appendChild(cell);
        cell.addEventListener('mousedown', (e) => e.preventDefault());
        // Written back a moment after the click.
        cell.addEventListener('click', () => { grid.replaceChildren(); setTimeout(() => { input.value = text.split(',')[0]; input.dataset.picked = text; input.setAttribute('aria-expanded', 'false'); }, 200); });
        grid.appendChild(row);
      }
    }, 750);
  });
}</script>`);

describe.skipIf(!executablePath)("failures from real runs", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function run(url: string, pages: (path: string) => string, more: Partial<CandidateAnswers> = {}) {
    const page: Page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: pages(new URL(route.request().url()).pathname) }));
    const report: FillReportEntry[] = [];
    const events: Array<Record<string, unknown>> = [];
    const mine = { ...answers, ...more };
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: url,
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: mine, resume: file },
      // A tenant the vault knows nothing about: the page is the application itself, no wall.
      ...(url.includes("myworkdayjobs") ? { workday: { company: "GDIT", find: async () => null } as unknown as FillerContext["workday"] } : {}),
      report: (e) => void report.push(e),
      log: (event, data) => void events.push({ event, ...data }),
    };
    let handoff: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      handoff = result;
      break;
    }
    const stored = await page.evaluate(() => ({ ...sessionStorage }) as Record<string, string>);
    expect(stored.sent).toBeUndefined();
    expect(stored.bad).toBeUndefined();
    const log = events.map((e) => JSON.stringify(e)).join("\n");
    return { page, handoff, report, log, events, stored };
  }
  const values = (page: Page, ids: string[]) => Promise.all(ids.map((id) => page.inputValue(`#${id}`)));
  const texts = async (page: Page, ids: string[]) => Promise.all(ids.map(async (id) => (await page.textContent(`#${id}`)) ?? ""));

  it("closes an Eightfold welcome overlay, keeps the resume off the match box, and fills the form", async () => {
    const { page, handoff, log, stored } = await run("https://jobs.example.test/careers/job/1", (path) => (path === "/careers/apply" ? APPLY : POSTING));
    expect(new URL(page.url()).pathname, log).toBe("/careers/apply");
    expect(stored.match, log).toBeUndefined();
    expect(await page.locator("#welcomeModal").count(), log).toBe(0);
    expect(await values(page, ["fn", "input-1", "input-2", "input-3", "input-4", "input-5", "input-6", "input-7"]), log).toEqual(["Zelda", "Online Job Board", "Yes", "Yes", "No", "", "None", ""]);
    expect(await page.evaluate(() => (document.getElementById("cv") as HTMLInputElement).files!.length), log).toBe(1);
    expect(handoff?.reason, log).toBe("UNKNOWN_FIELD");
    expect(handoff?.detail).toContain("Military Branch");
    expect(handoff?.detail).not.toContain("Visa status");
    await page.close();
  }, 90_000);

  it("never touches a privacy notice overlay", async () => {
    const { page, log } = await run("https://jobs.example.test/apply", () => ADP);
    expect(await page.locator(".modalOverlay").count(), log).toBe(1);
    await page.close();
  }, 60_000);

  const ADP_URL = "https://workforcenow.adp.example/mascsr/default/mdf/recruitment/recruitment.html";

  for (const inner of [true, false]) {
    it(`presses ADP's Consent & Continue only with the switch on (${inner ? "button in shadow root" : "bare component"})`, async () => {
      const { page, log, stored, events, handoff } = await run(ADP_URL, () => adpPage(NOTICE, inner), { autoPrivacyGate: true });
      expect([stored.consent, stored.declined, stored.talent], log).toEqual(["1", undefined, undefined]);
      expect(events.filter((e) => e.event === "agent.privacy_gate"), log).toEqual([{ event: "agent.privacy_gate", code: "PRIVACY_NOTICE", outcome: "PRESSED" }]);
      expect(await values(page, ["fn", "ln", "em"]), log).toEqual(["Zelda", "Quimby", "zelda@example.test"]);
      expect(handoff?.reason, log).toBe("FINAL_REVIEW");
      await page.close();
    }, 90_000);
  }

  it("asks the user about a privacy notice when the switch is off", async () => {
    const { page, log, stored, handoff } = await run(ADP_URL, () => adpPage(NOTICE));
    expect([stored.consent, stored.declined, stored.talent], log).toEqual([undefined, undefined, undefined]);
    expect(handoff?.code, log).toBe("PRIVACY_NOTICE");
    expect(handoff?.detail).toContain("privacy notice first");
    expect(handoff?.detail).toContain("Permissions");
    await page.close();
  }, 90_000);

  for (const extra of ["You also agree to receive SMS text messages.", "You also consent to a background check.", "This includes our arbitration agreement.", "We use cookies for tracking.", "Join our talent community."]) {
    it(`leaves a notice that is about more than privacy: ${extra}`, async () => {
      const { page, log, stored, handoff } = await run(ADP_URL, () => adpPage(`${extra} ${NOTICE}`), { autoPrivacyGate: true });
      expect([stored.consent, stored.declined], log).toEqual([undefined, undefined]);
      expect(handoff?.code, log).toBe("PRIVACY_NOTICE");
      await page.close();
    }, 90_000);
  }

  it("gives a Paylocity resume to the real upload, not the parser one", async () => {
    const { page, report, handoff, log } = await run("https://jobs.example.test/apply", () => PAYLOCITY);
    const count = (id: string) => page.evaluate((i) => (document.getElementById(i) as HTMLInputElement).files!.length, id);
    expect([await count("parse"), await count("cv")], log).toEqual([0, 1]);
    expect(report.filter((e) => /automatically fill/.test(e.label)).every((e) => !e.required), JSON.stringify(report)).toBe(true);
    expect(handoff?.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  }, 60_000);

  it("answers Workday dropdowns whose options are sentences or ranges", async () => {
    const { page, log } = await run("https://gdit.wd5.myworkdayjobs.com/en-US/careers/job/x/apply", () => WORKDAY, { employerName: "GDIT" });
    expect(await texts(page, ["travel", "md", "contractor", "rel", "gd", "range", "clear"]), log).toEqual([
      "Yes, up to 25% of the time", "No - I do not live in Maryland", "No, I am not", "No", "None", "$75,000 - $99,999", "None",
    ]);
    await page.close();
  }, 90_000);

  it("says what a Workday dropdown offered when nothing fits", async () => {
    const html = doc(`<main><h2>Application Questions</h2>${dropdown("travel", "Are you willing to travel?", ["Sometimes", "Rarely"])}</main>${WD_JS}`);
    const { page, events, log } = await run("https://gdit.wd5.myworkdayjobs.com/en-US/careers/job/x/apply", () => html);
    expect(events.find((e) => e.event === "generic.field"), log).toMatchObject({ outcome: "DEGRADED:NO_OPTION", optionsSeen: 2, optionsSample: ["Sometimes", "Rarely"] });
    await page.close();
  }, 60_000);

  it("fills a phone box that holds only the dial code", async () => {
    const { page, stored, log, report } = await run("https://jobs.example.test/apply", () => adpPhone(1));
    expect(stored.phone?.replace(/\D/g, ""), log).toBe("19105550188");
    expect(report.find((e) => e.label.startsWith("Mobile Number")), log).toMatchObject({ required: true, outcome: "FILLED", source: "profile" });
    await page.close();
  }, 60_000);

  it("writes a rejected field once more before asking", async () => {
    const { page, stored, log, handoff } = await run("https://jobs.example.test/apply", () => adpPhone(2));
    expect([stored.presses, handoff?.reason], log).toEqual(["2", "FINAL_REVIEW"]);
    expect(log).toContain("agent.retry_rejected");
    await page.close();
  }, 60_000);

  it("names a field the site keeps rejecting", async () => {
    const { page, log, handoff } = await run("https://jobs.example.test/apply", () => adpPhone(99));
    expect(handoff?.detail, log).toContain("Mobile Number");
    expect(handoff?.detail).not.toContain("All required fields are filled");
    await page.close();
  }, 90_000);

  const ZIPS = ["28401, Wilmington, NC, New Hanover", "28403, Wilmington, NC, New Hanover", "28403, Wrightsville, NC, New Hanover", "28403, Wilmington, NC, Pender"];
  const home = { postalCode: "28403", city: "Wilmington", county: "New Hanover", addressLine1: "12 Test Street" };

  it("picks the ZIP row for the saved city and county from a late grid, and the street", async () => {
    const { page, log } = await run("https://jobs.example.test/apply", () => oracle({ zip: ZIPS, street: ["12 Test Street, Wilmington, NC", "12 Test Street, Raleigh, NC"] }), home);
    await page.waitForTimeout(400); // the last choice is written back a moment after the click
    expect(await page.getAttribute("#zip", "data-picked"), log).toBe("28403, Wilmington, NC, New Hanover");
    expect(await page.getAttribute("#street", "data-picked"), log).toBe("12 Test Street, Wilmington, NC");
    await page.close();
  }, 90_000);

  it("leaves two counties to the user and logs only the shape of the suggestions", async () => {
    const { page, events, log } = await run("https://jobs.example.test/apply", () => oracle({ zip: ZIPS }), { ...home, county: undefined });
    expect(await page.getAttribute("#zip", "data-picked"), log).toBeNull();
    const field = events.find((e) => e.event === "generic.field");
    expect(field, log).toMatchObject({ outcome: "DEGRADED:NO_OPTION" });
    expect(field?.optionsSeen, log).toBeGreaterThan(0);
    expect(JSON.stringify(field)).not.toMatch(/28403|Wilmington/);
    await page.close();
  }, 90_000);

  it("leaves a graduation day that only the question's star asks for", async () => {
    const q = "Please indicate your most recent or expected graduation year/date";
    const html = doc(`<main><form><label for="fn">First Name*</label><input id="fn" required>
<label for="day">${q} - (Day) *</label><select id="day"><option value="">Select...</option><option>N/A</option><option>1</option><option>15</option></select></form></main>`);
    const { page, handoff, report, log } = await run("https://jobs.example.test/apply", () => html);
    expect(await page.inputValue("#day"), log).toBe("");
    expect(report.find((e) => e.label.includes("(Day)")), log).toMatchObject({ required: false, outcome: "SKIPPED" });
    expect(handoff?.detail ?? "", log).not.toContain("(Day)");
    await page.close();
  }, 60_000);
});
