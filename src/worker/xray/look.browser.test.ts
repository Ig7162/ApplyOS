import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JOB_URL, TENANT, workdayFixture } from "../automation/workday/fixtures";
import type { PageLike } from "../automation/types";
import { lookAtForm } from "./look";

/**
 * The look-only visit on a real Chrome DOM, over imitation pages. Every page records anything typed, chosen, uploaded or
 * sent, so a single write fails the test. No network. Skipped where no Chrome is installed (set CHROME_PATH).
 */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const ORIGIN = "https://careers.example.test";

const SPY = `<script>
  window.writes = [];
  for (const type of ['input', 'change', 'submit', 'keydown']) document.addEventListener(type, (e) => { window.writes.push(type); if (type === 'submit') e.preventDefault(); }, true);
  document.addEventListener('click', (e) => { if (e.target.closest('[data-never]')) window.writes.push('forbidden click'); }, true);
</script>`;

const LANDING = `<!doctype html><title>Engineer</title><main><h1>Engineer</h1><p>${"We build tools for small teams. ".repeat(10)}</p>
<a href="/apply">Apply now</a></main>`;

const FORM = `<!doctype html><title>Apply</title>${SPY}<div id="cookie-banner" class="cookie"><p>We use cookies</p><button type="button" data-never>Accept all</button></div><main><form action="/sent">
  <label for="first">First name *</label><input id="first" required>
  <label for="shift">Which shift can you cover? *</label><select id="shift" required><option value="">Select...</option><option>Days</option><option>Nights</option></select>
  <label for="resume">Resume *</label><input type="file" id="resume">
  <button data-never>Submit application</button></form></main>`;

const PAGE_ONE = `<!doctype html><title>Apply</title>${SPY}<main><h2>Step 1 of 3</h2><form>
  <label for="first">First name *</label><input id="first" required>
  <label for="why">What drew you to this work? *</label><textarea id="why" required></textarea>
  <button type="button" data-never>Next</button></form></main>`;

const WALL = `<!doctype html><title>Sign in</title>${SPY}<main><form><label for="e">Email</label><input id="e" type="email">
  <label for="p">Password</label><input id="p" type="password"><button data-never>Sign In</button></form></main>`;

const BLOCKED = `<!doctype html><title>Access denied</title><main><h1>Access Denied</h1><p>You don't have permission to access this page. Request blocked.</p></main>`;

// SuccessFactors career site: Apply is a menu, and its "Apply Now" leaves by script, late.
const MENU = `<!doctype html><title>Careers</title><main><h1>Software Engineer</h1>
<div class="btn-group"><button type="button" aria-haspopup="true" onclick="this.nextElementSibling.style.display='block'">Apply now</button>
<ul class="dropdown-menu" style="display:none"><li><a role="menuitem" href="#" data-never>Apply with LinkedIn</a></li>
<li><a role="menuitem" href="#" onclick="setTimeout(() => { location.href = '/signin' }, 2000); return false">Apply Now</a></li></ul></div></main>${SPY}`;

describe.skipIf(!executablePath)("look-only visit", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function look(url: string, pages: Record<string, string>): Promise<{ result: Awaited<ReturnType<typeof lookAtForm>>; page: Page }> {
    const page = await browser.newPage();
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      const body = pages[u.pathname] ?? pages[`${u.host}`];
      return body === undefined ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ contentType: "text/html", body });
    });
    const result = await lookAtForm(page as unknown as PageLike, url, { signal: new AbortController().signal, pollMs: 100, formWaitMs: 1500, settleMs: 150 });
    return { result, page };
  }
  const writes = (page: Page) => page.evaluate(() => (window as unknown as { writes?: string[] }).writes ?? []);

  it("follows Apply and reads the whole form without touching it", { timeout: 60_000 }, async () => {
    const { result, page } = await look(`${ORIGIN}/job`, { "/job": LANDING, "/apply": FORM });
    expect(result).toMatchObject({ coverage: "complete", code: null });
    expect(result.questions.map((q) => q.label.replace(/\s*\*$/, ""))).toEqual(["First name", "Which shift can you cover?", "Resume"]);
    expect(result.questions[1]!.options).toContain("Nights");
    expect(await writes(page)).toEqual([]);
    expect(await page.inputValue("#first")).toBe("");
  });

  it("says first page only on a multi-page form, and never presses Next", { timeout: 60_000 }, async () => {
    const { result, page } = await look(`${ORIGIN}/multi`, { "/multi": PAGE_ONE });
    expect(result.coverage).toBe("first_page");
    expect(result.questions).toHaveLength(2);
    expect(await writes(page)).toEqual([]);
  });

  it("stops at a sign-in", { timeout: 60_000 }, async () => {
    const { result, page } = await look(`${ORIGIN}/wall`, { "/wall": WALL });
    expect(result).toEqual({ coverage: "not_readable", code: "SIGN_IN", questions: [] });
    expect(await writes(page)).toEqual([]);
  });

  it("stops at Workday's sign-in wall without creating or signing in", { timeout: 90_000 }, async () => {
    const { result, page } = await look(JOB_URL, { [TENANT]: workdayFixture() });
    expect(result).toEqual({ coverage: "not_readable", code: "SIGN_IN", questions: [] });
    expect(await page.locator('input[type="password"]').evaluateAll((all) => all.map((e) => (e as HTMLInputElement).value).join(""))).toBe("");
  });

  it("stops at a block page", { timeout: 60_000 }, async () => {
    const { result } = await look(`${ORIGIN}/blocked`, { "/blocked": BLOCKED });
    expect(result.coverage).toBe("not_readable");
    expect(["BLOCKED", "NO_FORM"]).toContain(result.code);
  });

  it("opens an Apply menu, takes its Apply Now and calls the sign-in a sign-in", { timeout: 60_000 }, async () => {
    const { result } = await look(`${ORIGIN}/job`, { "/job": MENU, "/signin": WALL });
    expect(result).toMatchObject({ code: "SIGN_IN" });
  });

  it("never opens LinkedIn", async () => {
    const { result } = await look("https://www.linkedin.com/jobs/view/1", {});
    expect(result.code).toBe("SITE_NOT_READ");
  });
});
