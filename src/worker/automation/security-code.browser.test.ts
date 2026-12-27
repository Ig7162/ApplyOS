import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installNameShim } from "./greenhouse-filler";
import { enumerateFormFields } from "./greenhouse/enumerate";
import { securityCodeShowing } from "./security-code";
import type { PageLike } from "./types";

/** Greenhouse's code step on a real Chrome DOM, no network. Skipped without Chrome. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const URL_ = "https://job-boards.greenhouse.io/acme/jobs/1";
const boxes = (attrs: (n: number) => string) => Array.from({ length: 8 }, (_, n) => `<input type="text" maxlength="1" ${attrs(n)}>`).join("");
const marked = `<form id="application-form"><label for="first_name">First Name</label><input id="first_name">
<fieldset id="email-verification"><legend>Security code *</legend><p>A code was sent to z@example.test.</p>${boxes((n) => `id="security-input-${n}"`)}</fieldset></form>`;
const bare = `<form><p>Enter your security code</p>${boxes((n) => `aria-label="Character ${n + 1}"`)}</form>`;
const plain = `<form id="application-form"><label for="first_name">First Name</label><input id="first_name" maxlength="1"></form>`;

describe.skipIf(!executablePath)("the security code step", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  const serve = async (url: string, body: string) => {
    const page = await browser.newPage();
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body }));
    await page.goto(url);
    return page;
  };

  it.each([[marked, true], [bare, true], [plain, false]])("is told apart", async (body, showing) => {
    const page = await serve(URL_, body);
    expect(await securityCodeShowing(page satisfies PageLike)).toBe(showing);
  }, 60_000);

  it("is not looked for elsewhere, and its boxes are no fields of the form", async () => {
    expect(await securityCodeShowing(await serve("https://jobs.example.test/apply", bare))).toBe(false);
    const page = await serve(URL_, marked);
    await page.evaluate(installNameShim);
    expect(JSON.stringify(await page.evaluate(enumerateFormFields, { tag: false }))).not.toMatch(/security/i);
  }, 60_000);
});
