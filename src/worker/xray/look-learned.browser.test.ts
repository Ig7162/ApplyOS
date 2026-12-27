import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORACLE, oracle } from "../automation/generic/live2-fixtures";
import { paylocityApply } from "../automation/generic/realsites-fixtures";
import { paylocity } from "../automation/generic/shadow-fixtures";
import type { PageLike } from "../automation/types";
import { lookAtForm } from "./look";

/**
 * The look-only visit over imitations of what live sites showed: a welcome pop-up, a privacy notice, custom labels, an
 * email-first page. No network. Skipped where no Chrome is installed (set CHROME_PATH).
 */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const ORIGIN = "https://careers.example.test";
const SPY = `<script>
  window.writes = [];
  for (const type of ['input', 'change', 'submit', 'keydown']) document.addEventListener(type, (e) => { window.writes.push(type); if (type === 'submit') e.preventDefault(); }, true);
</script>`;
const doc = (body: string) => `<!doctype html><meta charset="utf-8"><title>Apply</title>${SPY}<style>.modalOverlay{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:1000}.modalBox{margin:80px auto;width:420px;background:#fff;padding:20px}</style>${body}`;

// Eightfold: the welcome overlay over the posting, whose own match box takes a resume.
const welcome = `<div id="welcomeModal" class="modalOverlay" role="dialog" aria-modal="true" aria-labelledby="wt"><div class="modalBox"><button class="modalClose" aria-label="Close welcome message" onclick="document.getElementById('welcomeModal').remove()">×</button><h3 id="wt">Welcome to the new Careers Site!</h3><p>Our new careers experience is here.</p></div></div>`;
const EIGHTFOLD = doc(`<main><h1>Software Engineer</h1><a href="/careers/apply">Apply Now</a>
<div class="match"><p>Use AI to find out how well you match with this job</p><label class="btn">Upload resume<input type="file" style="display:none"></label></div><p>${"About the role. ".repeat(20)}</p></main>${welcome}`);
const EIGHTFOLD_FORM = doc(`<main><form><label for="fn">First Name*</label><input id="fn" required><label for="mb">Military Branch*</label><input id="mb" required><button type="submit">Submit application</button></form></main>`);

// ADP: Apply opens a privacy notice. Agreeing is the user's (or their own switch during a run), never the look's.
const ADP = doc(`<main><h1>Software Developer</h1><button type="button" id="apply">Apply</button><p>About the role.</p></main>
<template id="notice"><div class="modalOverlay" role="dialog" aria-modal="true"><div class="modalBox"><h3>Privacy Policy</h3><p>Please read our <a href="/privacy">Privacy Policy</a>.</p>
<button type="button" onclick="sessionStorage.consent = 1">Consent &amp; Continue</button> <button type="button" onclick="sessionStorage.declined = 1">Decline &amp; Close</button><button type="button" aria-label="Close" onclick="sessionStorage.closed = 1">×</button></div></div></template>
<script>document.getElementById('apply').onclick = () => document.body.appendChild(document.getElementById('notice').content.cloneNode(true));</script>`);

// Rippling: div selects beside a label div, and a file input behind a custom drop zone.
const RIPPLING = doc(`<main><form>
<div class="row"><div class="css-label">Preferred office</div><div class="control"><div role="combobox" aria-label="Select" tabindex="0">Select</div></div></div>
<div class="row"><div class="control"><div role="combobox" aria-label="Select" tabindex="0">Select</div></div><div data-testid="field-label">Notice period</div></div>
<div class="upload"><div class="title">Resume *</div><div class="zone"><button type="button">Upload</button><span>Total 0 file selected</span><input type="file" tabindex="-1" style="display:none"></div></div>
</form></main>`);

describe.skipIf(!executablePath)("look-only visit: what live sites showed", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function look(url: string, pages: Record<string, string>) {
    const page = await browser.newPage();
    await page.route("**/*", (route) => {
      const body = pages[new URL(route.request().url()).pathname];
      return body === undefined ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ contentType: "text/html", body });
    });
    const result = await lookAtForm(page as unknown as PageLike, url, { signal: new AbortController().signal, pollMs: 100, formWaitMs: 1500, settleMs: 150 });
    return { result, page, labels: result.questions.map((q) => q.label.replace(/\s*(\*|\(required\))$/, "")) };
  }
  const writes = (page: Page) => page.evaluate(() => (window as unknown as { writes?: string[] }).writes ?? []);
  const only = (html: string, url: string) => ({ [new URL(url).pathname]: html });

  it("closes an Eightfold welcome pop-up, follows Apply, and reads the form", { timeout: 60_000 }, async () => {
    const { result, page, labels } = await look(`${ORIGIN}/careers/job`, { "/careers/job": EIGHTFOLD, "/careers/apply": EIGHTFOLD_FORM });
    expect(result).toMatchObject({ coverage: "complete", code: null });
    expect(labels).toEqual(["First Name", "Military Branch"]);
    expect(await writes(page)).toEqual([]);
  });

  it("stops at ADP's privacy notice with its own code, pressing nothing on it", { timeout: 60_000 }, async () => {
    const { result, page } = await look(`${ORIGIN}/adp`, { "/adp": ADP });
    expect(result).toEqual({ coverage: "not_readable", code: "PRIVACY_NOTICE", questions: [] });
    expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
    expect(await writes(page)).toEqual([]);
  });

  it("reads Rippling's labels", { timeout: 60_000 }, async () => {
    const { result, page, labels } = await look(`${ORIGIN}/rippling`, { "/rippling": RIPPLING });
    expect(result).toMatchObject({ coverage: "complete", code: null });
    expect(labels).toEqual(["Preferred office", "Notice period", "Resume"]);
    expect(await writes(page)).toEqual([]);
  });

  it("reads Oracle's email and privacy box as the first page, ticking and pressing nothing", { timeout: 60_000 }, async () => {
    const { result, page, labels } = await look(ORACLE, only(oracle, ORACLE));
    expect(result).toMatchObject({ coverage: "first_page", code: null });
    expect(labels).toEqual(["Email Address", "I have read the Important Privacy Information"]);
    expect(await page.isChecked('input[type="checkbox"]')).toBe(false);
    expect(await writes(page)).toEqual([]);
  });

  it.each([["application page", paylocityApply], ["employer panels", paylocity]])("reads Paylocity's %s", { timeout: 60_000 }, async (_, html) => {
    const { result, page, labels } = await look(`${ORIGIN}/paylocity`, { "/paylocity": html });
    expect(result).toMatchObject({ coverage: "complete", code: null });
    expect(labels).toContain("First Name");
    expect(labels.join("|")).not.toMatch(/Unlabelled/);
    expect(await writes(page)).toEqual([]);
  });
});
