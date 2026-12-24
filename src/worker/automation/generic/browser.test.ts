import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller, isResumeField } from "../generic-filler";
import { installNameShim } from "../greenhouse-filler";
import type { FillerContext, PageLike, StepResult } from "../types";
import { classifyClick, type ClickContext } from "./clicks";
import { pageScanSchema, scanPage, type PageScan } from "./scan";

/**
 * The in-page scan and the guarded actions against a real Chrome DOM. No network: every request is answered from the
 * strings below. Skipped where no Chrome is installed (set CHROME_PATH to point at one).
 */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const ORIGIN = "https://careers.example.test";

const LANDING = `<!doctype html><title>Engineer</title><nav><input placeholder="Search"></nav><main><h1>Engineer</h1>
<p>${"We build tools for small teams and want a curious engineer. ".repeat(6)}</p>
<a href="/apply">Apply now</a></main>`;

const FORM = `<!doctype html><title>Apply</title><main>
<div id="cookie-banner"><label><input type="checkbox" id="ck"> Analytics cookies</label></div>
<form id="f" action="/submitted">
  <label for="first">First name *</label><input id="first">
  <label>Last name <input id="last" required></label>
  <input aria-label="Email address" id="mail" type="email" required>
  <input placeholder="Phone" id="phone">
  <div style="position:absolute;left:-9999px"><label for="hp">Website</label><input id="hp"></div>
  <input id="hp2" tabindex="-1">
  <div aria-hidden="true"><input id="hp3" aria-label="Email"></div>
  <label for="country">Country</label><select id="country" required><option value="">Select...</option><option value="ca">Canada</option><option value="us">United States</option></select>
  <fieldset><legend>Are you legally authorized to work in the United States? *</legend>
    <label><input type="radio" name="auth" value="y"> Yes</label><label><input type="radio" name="auth" value="n"> No</label></fieldset>
  <fieldset><legend>Which languages do you speak?</legend>
    <label><input type="checkbox" name="lang" value="en"> English</label><label><input type="checkbox" name="lang" value="fr"> French</label></fieldset>
  <div><p>Will you now require visa sponsorship? *</p><div><button type="button" aria-pressed="false">Yes</button><button type="button" aria-pressed="false">No</button></div></div>
  <div class="field"><label id="schoolLabel" for=":r1:">School</label>
    <div><input id=":r1:" role="combobox" aria-controls=":r2:" aria-expanded="false" aria-labelledby="schoolLabel" autocomplete="off"><span class="single-value" hidden></span></div>
    <ul id=":r2:" role="listbox" hidden></ul></div>
  <label for="resume">Resume/CV *</label><input type="file" id="resume" accept=".pdf,.docx" style="display:none">
  <label for="cover">Cover letter</label><input type="file" id="cover" accept=".pdf">
  <label for="why">Why do you want to work here?</label><textarea id="why" maxlength="500"></textarea>
  <button>Submit application</button>
</form></main>
<script>
  window.submitted = false;
  document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault(); window.submitted = true; });
  for (const b of document.querySelectorAll('button[aria-pressed]')) b.onclick = () => {
    for (const o of b.parentElement.children) o.setAttribute('aria-pressed', String(o === b));
  };
  const input = document.getElementById(':r1:'), list = document.getElementById(':r2:');
  const schools = ['University of North Carolina Wilmington', 'University of North Carolina at Charlotte'];
  const render = () => {
    list.innerHTML = ''; list.hidden = false; input.setAttribute('aria-expanded', 'true');
    for (const s of schools.filter((x) => x.toLowerCase().includes(input.value.toLowerCase()))) {
      const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = s;
      li.onclick = () => { input.value = s; list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
      list.appendChild(li);
    }
  };
  input.addEventListener('click', render); input.addEventListener('input', render);
</script>`;

/** Shaped like a Rippling form: div selects beside a label div, and file inputs hidden behind a custom drop zone. */
const RIPPLING = `<!doctype html><title>Apply</title><main><form>
<div class="row"><div class="css-label">Preferred office</div><div class="control"><div role="combobox" aria-label="Select" tabindex="0">Select</div></div></div>
<div class="row"><div class="control"><div role="combobox" aria-label="Select" tabindex="0">Select</div></div><div data-testid="field-label">Notice period</div></div>
<div class="row"><p>Favorite tool</p><input aria-label="textbox"></div>
<div class="row"><div><input aria-label="textbox"></div></div>
<div class="upload"><div class="title">Resume *</div><div class="zone"><button type="button">Upload</button><span>Total 0 file selected</span>
  <input type="file" tabindex="-1" aria-hidden="true" style="display:none"></div></div>
<div class="upload"><div class="title">Cover letter</div><div class="zone"><button type="button">Upload</button><span>Total 0 file selected</span>
  <input type="file" tabindex="-1" style="opacity:0"></div></div>
</form></main>`;

describe.skipIf(!executablePath)("generic filler on a real browser DOM", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it("names custom components and finds resume inputs behind drop zones", async () => {
    const page = await browser.newPage();
    await page.setContent(RIPPLING);
    await page.evaluate(installNameShim);
    const read = async () => pageScanSchema.parse(await page.evaluate(scanPage, { tag: true, max: 250, maxControls: 120 })).fields;
    const fields = await read();
    expect(fields.map((f) => f.label)).toEqual(["Preferred office", "Notice period", "Favorite tool", "Unlabelled field 1 on this page", "Resume *", "Cover letter"]);
    expect(fields.map((f) => f.label)).toEqual((await read()).map((f) => f.label));
    const files = fields.filter((f) => f.kind === "file");
    expect(files.map((f) => [f.zone, f.required])).toEqual([["resume", true], ["cover", false]]);
    expect(files.map((f) => isResumeField(f, fields))).toEqual([true, false]);
    await page.locator(files[0]!.selector).setInputFiles({ name: "r.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
    expect((await read()).find((f) => f.zone === "resume")?.filled).toBe(true);
    await page.close();
  });

  it("tells an Apply control from a submit button, and ignores a header sign-in", async () => {
    const page = await browser.newPage();
    const read = async (body: string) => {
      await page.setContent(body);
      await page.evaluate(installNameShim);
      return pageScanSchema.parse(await page.evaluate(scanPage, { tag: true, max: 250, maxControls: 120 }));
    };
    const ctx: ClickContext = { hasForm: false, entries: { education: 0, experience: 0 }, added: { education: 0, experience: 0 } };
    const clickable = (scan: PageScan) => scan.controls.map((c) => [c.text, classifyClick(c, ctx)]);
    const submit = await read('<form><input aria-label="Email"><button>Apply now</button></form>');
    expect(clickable(submit)).toEqual([["Apply now", null]]);
    const opener = await read('<header><input type="password"></header><button type="button">Apply for this job</button><a href="#">Apply with LinkedIn</a>');
    expect(clickable(opener)).toEqual([["Apply for this job", "apply"], ["Apply with LinkedIn", null]]);
    expect(opener.password).toBe(false);
    const steps = await read(
      '<main><h2>Education</h2><label>City <input></label><p class="field-error">City is required</p><form><input aria-label="x"><button>Save and continue</button><button>Submit application</button></form></main><div id="cookie-banner">We use cookies <button>Reject all</button><button>Accept all</button></div>',
    );
    expect(clickable(steps)).toEqual([["Save and continue", "next"], ["Submit application", null], ["Reject all", "cookie_reject"], ["Accept all", null]]);
    expect(steps).toMatchObject({ errors: ["City is required"], cookieBanner: true, reviewPage: false });
    expect(steps.fields[0]?.section).toBe("Education");
    expect((await read("<h1>Review your application</h1>")).reviewPage).toBe(true);
  }, 60_000);

  it("does not label a field with its machine id", async () => {
    const page = await browser.newPage();
    const id = (n: number) => `multiQuestionAnswer${2002460 + n}`;
    await page.setContent(`<form>
      <div><label for="${id(1)}">${id(1)}</label><textarea id="${id(1)}" name="${id(1)}" aria-describedby="h1"></textarea><p id="h1">Why this team?</p></div>
      <div><p>Describe a project you shipped</p><label for="${id(2)}">${id(2)}</label><textarea id="${id(2)}"></textarea></div>
      <fieldset><legend>Preferred office</legend><input aria-label="${id(3)}" name="${id(3)}"></fieldset>
      <div><input aria-label="${id(4)}" placeholder="Nickname"></div>
      <div><input name="${id(5)}" aria-label="${id(5)}"></div>
    </form>`);
    await page.evaluate(installNameShim);
    const scan = pageScanSchema.parse(await page.evaluate(scanPage, { tag: true, max: 250, maxControls: 120 }));
    expect(scan.fields.map((f) => f.label)).toEqual(["Why this team?", "Describe a project you shipped", "Preferred office", "Nickname", id(5)]);
  }, 60_000);

  it("lists inline and lazy iframes", async () => {
    const page = await browser.newPage();
    await page.setContent('<iframe srcdoc="<p>hi</p>" style="width:1px;height:1px"></iframe><iframe data-src="https://forms.example.test/embed?x=1" style="height:300px"></iframe><iframe></iframe>');
    await page.evaluate(installNameShim);
    const scanned = pageScanSchema.parse(await page.evaluate(scanPage, { tag: false, max: 250, maxControls: 120 }));
    expect(scanned.iframes).toEqual(["srcdoc", "https://forms.example.test/embed?x=1"]);
  }, 60_000);

  it("follows Apply, fills what the profile answers and never submits", async () => {
    const page = await browser.newPage();
    const requested: string[] = [];
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      requested.push(path);
      return route.fulfill({ contentType: "text/html", body: path === "/apply" ? FORM : LANDING });
    });
    const answers = buildCandidateAnswers(
      {
        schemaVersion: 1,
        basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "910-555-0188", location: { country: "US" }, links: [] },
        work: [],
        education: [{ institution: "UNC Wilmington", degree: "BS", field: "Computer Science", startDate: "2022-08", endDate: "2026-12" }],
        skills: [],
        certifications: [],
        projects: [],
      },
      { workAuthorization: "US citizen", requiresSponsorship: false },
      { authorizedToWorkUS: null, needsSponsorshipNow: null, needsSponsorshipFuture: null, residenceState: null, referralSource: null, pronouns: null, previouslyEmployedAtEmployer: null, inOfficeOk: null, is18OrOlder: null, preferredCodingLanguage: null, languages: ["English"], offerDeadline: null, locationPreferences: [], openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null, referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: false, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null },
    );
    const events: Array<Record<string, unknown>> = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: `${ORIGIN}/job/1`,
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: { name: "zelda.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") } },
      log: (event, data) => void events.push({ event, ...data }),
    };
    const filler = createGenericFiller({ settlePauseMs: 0, parsePauseMs: 0, pollMs: 50, formWaitMs: 1000, settleLoadMs: 1000, settleIdleMs: 1000, optionWaitMs: 1500, fieldTimeoutMs: 4000 });
    const handoffs: string[] = [];
    for await (const step of filler.run(ctx) as AsyncGenerator<StepResult>) {
      if (step.kind !== "NEEDS_HUMAN") continue;
      handoffs.push(step.reason);
      if (step.reason === "FINAL_REVIEW") break;
    }

    const state = await page.evaluate(() => {
      const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
      const files = (id: string) => (document.getElementById(id) as HTMLInputElement).files?.length ?? 0;
      return {
        first: value("first"), last: value("last"), mail: value("mail"), phone: value("phone"), country: value("country"),
        honeypots: value("hp") + value("hp2") + value("hp3"), why: value("why"), school: value(":r1:"),
        checked: Array.from(document.querySelectorAll<HTMLInputElement>("input:checked")).map((i) => `${i.name}=${i.value}`),
        pressed: document.querySelector('button[aria-pressed="true"]')?.textContent,
        resume: files("resume"), cover: files("cover"),
        submitted: (window as unknown as { submitted: boolean }).submitted,
      };
    });
    const fieldLog = events.filter((e) => e.event === "generic.field").map((e) => `${String(e.label)} | ${String(e.kind)} | ${String(e.outcome)}`);
    expect(state, fieldLog.join("\n")).toEqual({
      first: "Zelda", last: "Quimby", mail: "zelda@example.test", phone: "910-555-0188", country: "us", honeypots: "", why: "",
      school: "University of North Carolina Wilmington", checked: ["auth=y", "lang=en"], pressed: "No", resume: 1, cover: 0, submitted: false,
    });
    expect(handoffs).toEqual(["FINAL_REVIEW"]);
    expect(requested).toEqual(["/job/1", "/apply"]);
    expect(fieldLog).toHaveLength(12);
    expect(JSON.stringify(events)).not.toContain("zelda");
  }, 60_000);

  it("presses Next on a real page and stops at the one that only submits", async () => {
    const page = await browser.newPage();
    const html = `<main><form id="f">
      <div id="one"><label>First name <input required></label><label>Last name <input required></label><button id="n">Next</button></div>
    </form></main>
    <script>
      window.sent = 0;
      document.getElementById('f').addEventListener('submit', (e) => {
        e.preventDefault();
        if (document.getElementById('one')) document.getElementById('f').innerHTML = '<h2>Last step</h2><button>Submit application</button>';
        else window.sent += 1;
      });
    </script>`;
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    const resume = { schemaVersion: 1 as const, basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] };
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: `${ORIGIN}/steps`,
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}), resume: null },
    };
    const filler = createGenericFiller({ settlePauseMs: 0, pollMs: 50, formWaitMs: 500, settleLoadMs: 500, settleIdleMs: 500, fieldTimeoutMs: 4000 });
    const handoffs: string[] = [];
    for await (const step of filler.run(ctx) as AsyncGenerator<StepResult>) {
      if (step.kind !== "NEEDS_HUMAN") continue;
      handoffs.push(step.reason);
      break;
    }
    expect(handoffs).toEqual(["FINAL_REVIEW"]);
    expect(await page.locator("button").textContent()).toBe("Submit application");
    expect(await page.evaluate(() => (window as unknown as { sent: number }).sent)).toBe(0);
  }, 60_000);

  it("recheck reads what the user filled, by the labels the fillers report, without changing the page", async () => {
    const page = await browser.newPage();
    await page.setContent(`<form>
      <label>City <input required value="Austin"></label>
      <label>Size <select required><option value="">Select...</option><option value="m" selected>Medium</option></select></label>
      <fieldset><legend>Remote?</legend><label><input type="radio" name="r" checked> Yes</label><label><input type="radio" name="r"> No</label></fieldset>
      <label>Gender <input value="secret"></label>
      <label>Notes <textarea></textarea></label>
    </form>`);
    const before = await page.content();
    const fields = await createGenericFiller().recheck?.(page, page.url());
    expect(fields?.map((f) => [f.label, f.filled, f.value])).toEqual([
      // Untagged (never filled by a run) fields have no selector to read a value from.
      ["City", true, undefined], ["Size", true, undefined], ["Remote?", true, undefined], ["Gender", true, undefined], ["Notes", false, undefined],
    ]);
    await page.evaluate(installNameShim);
    expect(await page.content()).toBe(before);
    await page.evaluate(scanPage, { tag: true, max: 250, maxControls: 120 });
    const tagged = await createGenericFiller().recheck?.(page, page.url());
    expect(tagged?.map((f) => f.value)).toEqual(["Austin", "Medium", "Yes", undefined, undefined]);
  }, 60_000);
});
