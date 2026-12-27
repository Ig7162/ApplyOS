import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema, setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller, scan } from "../generic-filler";
import { readFormFields } from "../greenhouse-filler";
import type { EeoAnswers } from "@/domain/eeo-mapping";
import type { FillerContext, PageLike, StepResult } from "../types";

/** A live test of ten new jobs: imitations built from the facts of the pages that went wrong. Real Chrome, no network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [{ company: "Initech", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [],
});
const answers: CandidateAnswers = { ...buildCandidateAnswers(resume, {}), setup: setupFactsSchema.parse({}) };
const fast = { settlePauseMs: 0, parsePauseMs: 50, pollMs: 50, formWaitMs: 900, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 300, optionWaitMs: 500, fieldTimeoutMs: 3000 };
const file = { name: "Zelda_Quimby.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 test") };

const COUNT = `<script>document.addEventListener('submit', (ev) => { ev.preventDefault(); if (!ev.submitter || !ev.submitter.matches('.apply-now-button')) sessionStorage.sent = ev.submitter ? ev.submitter.textContent : 1; });</script>`;
const doc = (body: string) => `<!doctype html><title>Careers</title><meta charset="utf-8">${COUNT}${body}`;

// Oracle Recruiting posting: a Digital Assistant widget is the only thing with boxes; "Apply Now" is a submit button.
const chat = `<div class="oda-chat-widget" style="position:fixed;right:8px;bottom:8px;width:320px;background:#eee">
<div class="oda-chat-header"><h2>Personal Job Assistant</h2></div>
<div class="oda-chat-footer"><textarea placeholder="Ask Me Something" oninput="sessionStorage.chat = this.value"></textarea>
<input type="file" name="attachment" style="display:none" onchange="sessionStorage.chatFile = 1">
<button type="button" onclick="sessionStorage.bad = 'Send'">Send</button></div></div>`;
const ORACLE = doc(`<main><h1>Software Engineer</h1><p>${"About the role. ".repeat(20)}</p>
<form><input type="hidden" name="job" value="1"><button type="submit" class="apply-now-button" onclick="location.href='/apply'">Apply Now</button></form></main>${chat}`);
const APPLY = doc(`<main><form><label for="fn">First Name*</label><input id="fn" required><label for="ln">Last Name*</label><input id="ln" required>
<label for="em">Email*</label><input id="em" type="email" required><label for="cv">Resume*</label><input type="file" id="cv" required><button type="submit">Submit application</button></form></main>${chat}`);

// SuccessFactors career page: a search bar, a job alert with its own submit, and Apply behind a dropdown.
const CAPGEMINI = doc(`<main>
<form class="jobSearch"><input type="text" placeholder="Search by Keyword"><input type="text" placeholder="Search by Location"><input type="submit" value="Search Jobs"></form>
<h1>Software Engineer</h1>
<form id="emailsubscribe" class="emailsubscribe-form"><label for="freq">Select how often (in days) to receive an alert:</label><input id="freq" type="number" value="7" onchange="sessionStorage.alert = 1"><input type="submit" value="Create Alert"></form>
<div class="btn-group btn-social-apply"><button type="button" class="dropdown-toggle" data-toggle="dropdown" aria-haspopup="true" aria-label="Apply now" onclick="document.querySelector('.dropdown-menu').style.display='block'">Apply now</button>
<ul class="dropdown-menu" style="display:none">
<li class="social-apply-option"><a role="menuitem" href="#" onclick="sessionStorage.bad='linkedin'; return false">Apply with LinkedIn</a></li>
<li class="social-apply-option"><a role="menuitem" href="#" id="applyOption-top-manual" class="applyOption" aria-label="Apply Now" onclick="location.href='/apply'; return false">Apply Now</a>
<a href="javascript:sessionStorage.bad='help'" aria-label="Apply now Help">Apply now Help</a></li></ul></div></main>`);

/** A page whose only box says nothing about the candidate: never "filled". */
const NOBODY = doc(`<main><form><label for="ref">How did you hear about us?</label><select id="ref"><option value="">Select</option><option selected>Online Job Board</option></select><button type="submit">Submit application</button></form></main>`);

// Paylocity: a dialog over step 1 that takes only the resume, with no close or skip; the form has its own upload and tick.
const paylocity = (closes: boolean) => doc(`<style>.modal{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:10}.modal>div{margin:100px auto;width:400px;background:#fff;padding:20px}</style>
<main><form><p>Step 1 of 5</p><label for="fn">First Name*</label><input id="fn" required><label for="ln">Last Name*</label><input id="ln" required><label for="em">Email*</label><input id="em" type="email" required>
<label for="btn-resume">Select Resume to Upload</label><input type="file" id="btn-resume" onchange="sessionStorage.main = 1">
<label><input type="checkbox" id="useAttachedResumeToFillOutApplication" checked> Fill out application with my resume</label>
<button type="submit">Submit application</button></form></main>
<div class="modal" role="dialog" aria-modal="true" id="gate"><div><h2>Apply with resume</h2><p>Upload your resume and we'll automatically fill out your application</p>
<button type="button" onclick="sessionStorage.chooser = 1">Upload Resume</button><input type="file" id="btn-forceResume" style="display:none"></div></div>
<script>document.getElementById('btn-forceResume').onchange = () => { sessionStorage.gate = Number(sessionStorage.gate || 0) + 1;
  ${closes ? "setTimeout(() => { document.getElementById('gate').style.display = 'none'; document.getElementById('fn').value = 'ZELDA Q'; document.getElementById('ln').value = 'Parsed'; }, 100);" : ""} };</script>`);

// JazzHR: the disability radios have no question of their own, and the form's signature boxes are plain "Name" and "Date".
const option = (i: number, text: string) => `<label><input type="radio" name="resumator-eeoc_disability-value" value="${i}" onchange="sessionStorage.disability = this.parentElement.textContent.trim()"> ${text}</label>`;
const JAZZ = doc(`<form><label for="fn">First Name*</label><input id="fn" required><label for="em">Email*</label><input id="em" type="email" required>
<div>${option(1, "YES, I HAVE A DISABILITY (or previously had a disability)")}${option(2, "NO, I DO NOT HAVE A DISABILITY")}${option(3, "I DO NOT WANT TO ANSWER")}</div>
<label for="sig">Name</label><input type="text" id="sig" name="resumator-eeoc_disability_signature-value" oninput="sessionStorage.signed = this.value">
<label for="dt">Date</label><input type="text" id="dt" name="resumator-eeoc_disability_date-value" oninput="sessionStorage.dated = this.value">
<button type="submit">Submit application</button></form>`);

describe.skipIf(!executablePath)("ten live jobs", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function run(url: string, pages: (path: string) => string, more = 0, profile: CandidateAnswers = answers, eeo?: EeoAnswers) {
    const page: Page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: pages(new URL(route.request().url()).pathname) }));
    const events: Array<Record<string, unknown>> = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: url,
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: profile, resume: file },
      report: () => {},
      log: (event, data) => void events.push({ event, ...data }),
      ...(eeo ? { eeo } : {}),
    };
    const handoffs: Array<Extract<StepResult, { kind: "NEEDS_HUMAN" }>> = [];
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      handoffs.push(result);
      if (handoffs.length > more) break;
      await page.waitForTimeout(300);
    }
    const stored = await page.evaluate(() => ({ ...sessionStorage }) as Record<string, string>);
    expect(stored.sent).toBeUndefined();
    expect(stored.bad).toBeUndefined();
    const log = events.map((e) => JSON.stringify(e)).join("\n");
    return { page, handoffs, first: handoffs[0]!, log, stored };
  }
  const JOB = "https://jobs.example.test/careers/job/1";

  it("never types into or uploads to a chat assistant, and takes Apply Now", { timeout: 90_000 }, async () => {
    const { page, first, log, stored } = await run(JOB, (path) => (path === "/apply" ? APPLY : ORACLE));
    expect(new URL(page.url()).pathname, log).toBe("/apply");
    expect(stored.chat, log).toBeUndefined();
    expect(stored.chatFile, log).toBeUndefined();
    expect(await page.inputValue("#fn"), log).toBe("Zelda");
    expect(first.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  });

  it("leaves a job alert alone and opens the Apply menu", { timeout: 90_000 }, async () => {
    const { page, first, log, stored } = await run(JOB, (path) => (path === "/apply" ? APPLY : CAPGEMINI));
    expect(new URL(page.url()).pathname, log).toBe("/apply");
    expect(stored.alert, log).toBeUndefined();
    expect(first.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  });

  it("waits for a menu's Apply Now that leaves late", { timeout: 90_000 }, async () => {
    const late = CAPGEMINI.replace("location.href='/apply'; return false", "setTimeout(() => { location.href = '/apply' }, 700); return false");
    const { page, first, log } = await run(JOB, (path) => (path === "/apply" ? APPLY : late));
    expect(new URL(page.url()).pathname, log).toBe("/apply");
    expect(first.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  });

  it("gives a resume-only pop-up the file once, then writes the saved answers over its guesses", { timeout: 90_000 }, async () => {
    const { page, first, log, stored } = await run("https://ats.example.test/apply", () => paylocity(true));
    expect(stored.gate, log).toBe("1");
    expect(stored.chooser).toBeUndefined();
    expect(await page.inputValue("#fn"), log).toBe("Zelda");
    expect(await page.inputValue("#ln"), log).toBe("Quimby");
    expect(stored.main, log).toBe("1");
    expect(await page.isChecked("#useAttachedResumeToFillOutApplication")).toBe(false);
    expect(first.reason, log + first.detail).toBe("FINAL_REVIEW");
    await page.close();
  });

  it("hands a resume pop-up that stays open to the user, saying so", { timeout: 90_000 }, async () => {
    const { page, first, log, stored } = await run("https://ats.example.test/apply", () => paylocity(false));
    expect(first.detail, log).toMatch(/resume pop-up stayed open/);
    expect(stored.gate).toBe("1");
    expect(await page.inputValue("#fn")).toBe("");
    await page.close();
  });

  it("signs a disability block only beside a consented answer, never by the name rule", { timeout: 90_000 }, async () => {
    const eeo: EeoAnswers = { gender: "DECLINE", hispanicLatino: "DECLINE", raceEthnicity: "DECLINE", veteranStatus: "DECLINE", disabilityStatus: "No, I do not have a disability" };
    const signer = { ...answers, autoESign: true, eSignatureName: "Zelda Quimby" };
    for (const { profile, given } of [{ profile: answers, given: undefined }, { profile: signer, given: eeo }]) {
      const { page, stored, log } = await run("https://ats.example.test/apply", () => JAZZ, 0, profile, given);
      expect(stored.signed, log).toBe(given ? "Zelda Quimby" : undefined);
      expect(Boolean(stored.dated), log).toBe(Boolean(given));
      expect(stored.disability, log).toBe(given ? "NO, I DO NOT HAVE A DISABILITY" : undefined);
      await page.close();
    }
  });

  it("is never ready without the candidate on the form", { timeout: 90_000 }, async () => {
    const { page, handoffs, log } = await run("https://ats.example.test/apply", () => NOBODY, 1);
    expect(handoffs.map((h) => h.reason), log).not.toContain("FINAL_REVIEW");
    await page.close();
  });
});

// Greenhouse: the question is a heading; what it asks stands in the description under the label.
const described = (id: string, label: string, help: string) => `<div class="field-wrapper"><label id="${id}-label" for="${id}">${label}</label>
<div id="${id}-description" class="question-description"><p>${help}</p></div><input id="${id}" type="text" aria-describedby="${id}-description ${id}-error" aria-required="true">
<p id="${id}-error" role="alert">This field is required.</p></div>`;
const GREENHOUSE = doc(`<form id="application-form">${described("q1", "Affirmation*", "I understand that GRVTY is an at-will employer. By signing above, I certify that all the information is true.")}
${described("q2", "Employment Eligibility Information*", "Are you authorized to work in the United States for any employer?")}
<label for="first_name">First Name*</label><input id="first_name" type="text" required><button type="submit">Submit</button></form>`);

describe.skipIf(!executablePath)("help text on a Greenhouse form", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it("is read with each question", async () => {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: GREENHOUSE }));
    await page.goto("https://job-boards.greenhouse.io/grvty/jobs/1");
    const fields = await readFormFields(page, true);
    const by = (label: string) => fields.find((f) => f.label === label);
    expect(by("Affirmation*")?.help).toMatch(/^I understand that GRVTY is an at-will employer/);
    expect(by("Affirmation*")?.help).not.toContain("required.");
    expect(by("Employment Eligibility Information*")?.help).toBe("Are you authorized to work in the United States for any employer?");
    expect(by("First Name*")?.help).toBeUndefined();
    await page.close();
  });
});

describe.skipIf(!executablePath)("a JazzHR disability block", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it("is named by its options and its boxes are the disability form's", async () => {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: JAZZ }));
    await page.goto("https://jobs.applytojob.com/apply/1");
    const fields = (await scan(page, true)).fields;
    expect(fields.find((f) => f.kind === "radio")).toMatchObject({ label: "Disability status (voluntary self-identification)", eeoSection: true });
    expect(fields.filter((f) => f.signs).map((f) => [f.label, f.signs, f.eeoSection])).toEqual([["Name", "name", true], ["Date", "date", true]]);
    await page.close();
  });
});
