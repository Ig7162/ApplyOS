import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applicationPreferencesSchema, resumeDataSchema, setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller } from "../generic-filler";
import type { FillerContext, PageLike, StepResult } from "../types";

/** The shapes of the Paylocity page that failed in a live run (class names shortened). Real Chrome, no network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [],
  education: [],
});
const prefs = applicationPreferencesSchema.parse({ salaryExpectation: { min: 80000, currency: "USD" }, earliestStartDate: "2027-01-04" });
const answers: CandidateAnswers = { ...buildCandidateAnswers(resume, prefs), addressLine1: "12 Quimby Lane", previouslyEmployedAtEmployer: false, setup: setupFactsSchema.parse({ textsOk: false }) };
const fast = { settlePauseMs: 0, parsePauseMs: 50, pollMs: 50, formWaitMs: 900, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 300, optionWaitMs: 500, fieldTimeoutMs: 2000 };

const group = (label: string, body: string) => `<div class="col-sm-6"><div class="form-group form-required"><label>${label}<span><em> (required)</em></span></label>${body}</div></div>`;
const rw = (id: string, label: string, options: string) =>
  group(label, `<div><div data-for="${label}" id="${id}" role="combobox" aria-owns="${id}__listbox" aria-expanded="false" aria-haspopup="true" tabindex="0" class="rw-dropdownlist rw-widget" data-options="${options}"><span tabindex="-1" class="rw-select rw-btn">..</span><div class="rw-input">--</div></div></div>`);

interface Shape {
  /** The first dropdown choice is lost. */
  lost?: boolean;
  /** The form is drawn anew each time the street box is left. */
  redraw?: boolean;
  /** What the street box's status line says once something is typed. */
  status?: string;
  /** The empty street box is already marked invalid, and the site never takes the mark off. */
  stale?: boolean;
  /** Typing opens a list that says there is nothing. */
  empty?: boolean;
  /** Leaving the street box: the site objects to a typed line, or empties it. */
  objects?: "message" | "empties";
  /** When the cookie banner is on the page from: the start, or only once the street is typed (then over everything). */
  banner?: "start" | "late";
}

/** The real markup: the label wraps two live status lines and the box; the list is drawn only when there is something. */
const address = (shape: Shape) => `<div class="col-sm-6"><label for="public-site-address-address-1"><span>Address Line 1</span><div><div role="status" aria-live="polite" aria-atomic="true"></div><div role="status" aria-live="polite" aria-atomic="true"></div><input ${shape.stale ? 'aria-invalid="true" ' : ""}aria-autocomplete="list" aria-controls="public-site-address-address-1-autocomplete-list" aria-expanded="false" autocomplete="off" role="combobox" id="public-site-address-address-1" maxlength="50" required type="text" value=""></div></label></div>`;

const banner = (late: boolean) => `<div id="onetrust-banner-sdk" class="otFlat bottom" style="position:fixed;left:0;right:0;bottom:0;height:${late ? "100%" : "125px"};background:#eee;z-index:2147483645">We use cookies.
<button type="button">Cookies Settings</button><button type="button" onclick="sessionStorage.accepted=1;this.parentElement.remove()">Accept All Cookies</button><button type="button" aria-label="Close" onclick="this.parentElement.remove()">x</button></div>`;
const wrapper = (z: number, attrs: string) => `<div ${attrs} style="position:fixed;inset:0;z-index:${z};opacity:0;pointer-events:none"></div>`;

const page = (shape: Shape) => `<!doctype html><title>Apply</title><meta charset="utf-8"><main><h1>Job Application</h1><form onsubmit="return false">
<div class="col-sm-6"><label for="info.firstName">First Name</label><input id="info.firstName" required></div>
<div class="col-sm-6"><label for="info.email">Email</label><input id="info.email" type="email" required></div>
${rw("info.smsConsent", "May we text you about your application?", "Yes|No")}
${address(shape)}
<div class="col-sm-6"><label for="info.city">City</label><input id="info.city" required></div>
<div class="col-sm-6"><label for="info.zip">Zip Code</label><input id="info.zip" required></div>
<div class="row"><div class="col-sm-5"><div class="form-group form-required"><label>Salary Range<span><em> (required)</em></span></label><input id="info.minimumDesiredSalary" data-for="Salary Range"></div></div>
<div class="col-sm-1"><div class="form-group"><label>&nbsp;to&nbsp;</label></div></div>
<div class="col-sm-5"><div class="form-group"><input id="info.maximumDesiredSalary" data-for="maximumDesiredSalary"></div></div></div>
${rw("info.desiredSalaryType", "Desired Salary Type", "Hourly|Salary|Daily")}
${rw("info.haveYouWorkedWithUsBefore", "Have you worked with us before?", "Yes|No")}
<div class="col-sm-6"><div class="form-group form-required"><label>Available to Start<span><em> (required)</em></span></label><div class="" format="MM/dd/yyyy"><div><div><input id="info.dateAvailableToStart" max="" min="1920-01-01" placeholder="MM/DD/YYYY" type="text" value=""></div><div><button type="button" data-pcty-flyout-id="info.dateAvailableToStart-flyout" id="info.dateAvailableToStart-button" aria-controls="info.dateAvailableToStart-flyout" aria-haspopup="dialog" aria-expanded="false"><svg width="16" height="16"><rect width="16" height="16"/></svg></button></div><div><div aria-expanded="false" aria-hidden="true" id="info.dateAvailableToStart-flyout" role="dialog"></div></div></div></div></div></div>
<button type="submit">Submit Application</button>
</form></main>
<div style="height:40px"></div>
${wrapper(500, 'class="backdrop"')}${wrapper(505, 'id="0citrus-modal-wrapper" class="modal in"')}${wrapper(1000, 'id="forceUploadResumeModal" class="modal"')}
${shape.banner === "start" ? banner(false) : ""}
<template id="late">${banner(true)}</template>
<script>
const form = document.querySelector('form');
form.addEventListener('submit', () => { sessionStorage.sent = 1; });
let lost = false, late = false;
// A controlled date box: what is not a date in the making is put back, and leaving it reformats or empties it.
const date = document.getElementById('info.dateAvailableToStart');
let kept = '';
date.addEventListener('input', () => { if (/^\\d{2}\\/\\d{2}\\/\\d{4}$/.test(date.value)) kept = date.value; else date.value = kept; });
date.addEventListener('blur', () => { const m = /^(\\d{1,2})\\/(\\d{1,2})\\/(\\d{4})$/.exec(date.value); kept = m ? m[1].padStart(2, '0') + '/' + m[2].padStart(2, '0') + '/' + m[3] : ''; date.value = kept; });
// The street box says what its search found; nothing ever comes.
const street = document.getElementById('public-site-address-address-1');
const status = street && street.parentElement.querySelector('[role=status]');
form.addEventListener('input', (e) => { if (${shape.status !== undefined} && e.target.id === 'public-site-address-address-1') e.target.parentElement.querySelector('[role=status]').textContent = e.target.value ? '${shape.status}' : ''; });
form.addEventListener('input', (e) => {
  if (!${shape.empty === true} || e.target.id !== 'public-site-address-address-1' || document.getElementById('public-site-address-address-1-autocomplete-list')) return;
  e.target.insertAdjacentHTML('afterend', '<ul id="public-site-address-address-1-autocomplete-list" role="listbox"><li>No options</li></ul>');
  e.target.setAttribute('aria-expanded', 'true');
});
form.addEventListener('focusout', (e) => {
  if (e.target.id !== 'public-site-address-address-1') return;
  document.getElementById('public-site-address-address-1-autocomplete-list')?.remove();
  if (${shape.objects === "empties"}) setTimeout(() => { e.target.value = ''; }, 50);
  if (${shape.objects === "message"} && e.target.value) e.target.closest('.col-sm-6').insertAdjacentHTML('beforeend', '<div class="field-error">Please select an address from the list</div>');
});
if (${shape.redraw === true}) form.addEventListener('focusout', (e) => {
  if (e.target.id !== 'public-site-address-address-1') return;
  for (const i of form.querySelectorAll('input')) i.setAttribute('value', i.value);
  form.innerHTML = form.innerHTML.replace(/ data-applyos-[a-z-]+="[^"]*"/g, '');
});
form.addEventListener('input', (e) => {
  if (${shape.banner === "late"} && !late && e.target.id === 'public-site-address-address-1') { late = true; document.body.appendChild(document.getElementById('late').content.cloneNode(true)); }
});
document.addEventListener('click', (e) => {
  const box = e.target.closest('.rw-dropdownlist');
  if (!box) return;
  let list = box.querySelector('[role=listbox]');
  const picked = e.target.closest('[role=option]');
  // The first choice made here is lost (the page was still busy with the address it parsed).
  if (picked && ${shape.lost === true} && !lost && box.id === 'info.haveYouWorkedWithUsBefore') { lost = true; list.remove(); return; }
  if (picked) box.querySelector('.rw-input').textContent = picked.textContent;
  if (!list) {
    list = document.createElement('ul'); list.id = box.id + '__listbox'; list.setAttribute('role', 'listbox'); list.style.display = 'none';
    for (const o of box.dataset.options.split('|')) { const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = o; list.appendChild(li); }
    box.appendChild(list);
  }
  const open = list.style.display !== 'none';
  list.style.display = open ? 'none' : '';
  box.setAttribute('aria-expanded', String(!open));
});
</script>`;

describe.skipIf(!executablePath)("the Paylocity page that failed live", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it.each<Shape>([{}, { lost: true }, { redraw: true, banner: "start" }, { banner: "late" }, { status: "No results found" }, { status: "0 results available.", redraw: true }, { stale: true }, { empty: true }, { objects: "message" }, { objects: "empties" }])("fills the pay pair, the dropdowns, the street and the date (%j)", { timeout: 120_000 }, async (shape) => {
    const tab = await browser.newPage();
    tab.setDefaultTimeout(3_000);
    await tab.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: page(shape) }));
    const events: Array<Record<string, unknown>> = [];
    const labels: string[] = [];
    const ctx: FillerContext = {
      page: tab satisfies PageLike,
      jobUrl: "https://recruiting.paylocity.test/Recruiting/Jobs/Apply/1",
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: { name: "r.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") } },
      report: (e) => void labels.push(e.label),
      log: (event, data) => void events.push({ event, ...data }),
    };
    let first: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      first = result;
      break;
    }
    const log = events.map((e) => JSON.stringify(e)).join("\n") + first?.detail;
    const value = (id: string) => tab.inputValue(`[id="${id}"]`);
    const shown = (id: string) => tab.textContent(`[id="${id}"] .rw-input`);
    expect(await value("info.minimumDesiredSalary"), log).toBe("80000");
    expect(await value("info.maximumDesiredSalary"), log).toBe("");
    expect(labels, log).not.toContain("to");
    expect(await shown("info.smsConsent"), log).toBe("No");
    expect(await shown("info.desiredSalaryType"), log).toBe("Salary");
    expect(await shown("info.haveYouWorkedWithUsBefore"), log).toBe("No");
    expect(await value("public-site-address-address-1"), log).toBe(shape.objects ? "" : "12 Quimby Lane");
    if (shape.objects) expect(log).toContain(shape.objects === "message" ? '"cause":"SITE_REFUSED"' : '"cause":"NOT_KEPT"');
    expect(await value("info.zip"), log).toBe("28403");
    expect(await tab.evaluate(() => sessionStorage.accepted), log).toBeUndefined();
    if (shape.banner) expect(await tab.locator("#onetrust-banner-sdk").count(), log).toBe(0);
    expect(await value("info.dateAvailableToStart"), log).toBe("01/04/2027");
    // A mark the site never takes off is kept as filled, but the form is not called proven while it shows.
    expect(first?.reason, log).toBe(shape.objects || shape.stale ? "UNKNOWN_FIELD" : "FINAL_REVIEW");
    if (shape.stale) expect(log).toMatch(/"label":"Address Line 1"[^\n]*"outcome":"FILLED"/);
    expect(await tab.evaluate(() => sessionStorage.sent), log).toBeUndefined();
    await tab.close();
  });
});
