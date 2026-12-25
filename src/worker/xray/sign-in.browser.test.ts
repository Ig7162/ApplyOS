import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller } from "../automation/generic-filler";
import { extractJobDescription } from "../automation/job-description";
import { createTabs, type TabPage, type Tabs } from "../automation/tabs";
import type { FillerContext, PageLike, StepResult } from "../automation/types";
import { lookAtForm } from "./look";

/**
 * Apply, a chain of client-side redirects, then a sign-in that asks for the account name alone (as on a real IBM job),
 * on a real Chrome DOM with no network. Neither the look nor the run may type, tick or press there. Skipped without
 * Chrome (CHROME_PATH).
 */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const JOB = "https://careers.example.test/job";
const LOGIN = "https://login.example.test/authsvc";
const SPY = `<script>
  for (const type of ['input', 'change', 'submit', 'keydown', 'click']) document.addEventListener(type, (e) => {
    sessionStorage.setItem('writes', (sessionStorage.getItem('writes') || '') + type + ' '); if (type === 'submit') e.preventDefault(); }, true);
</script>`;
const landing = (apply: string) => `<!doctype html><title>Engineer</title><main><h1>Engineer</h1><p>${"We build tools for small teams. ".repeat(20)}</p>${apply}</main>`;
const hop = (to: string, ms: number) => `<!doctype html><title>Loading</title><p>Loading</p><script>setTimeout(() => location.replace('${to}'), ${ms})</script>`;
const SIGN_IN = `<!doctype html><title>IBMid</title>${SPY}<main><h1>Log in to IBM</h1><a href="/create">Create an IBMid</a><form>
  <label for="id">IBMid</label><input id="id" type="text"><a href="/forgot">Forgot IBMid?</a>
  <label><input type="checkbox" id="remember"> Remember me</label><button type="submit">Continue</button></form></main>`;
const PAGES: Record<string, string> = {
  "/job": landing('<a href="/r1">Apply now</a>'),
  "/popup": landing(`<button type="button" onclick="window.open('${LOGIN}')">Apply now</button>`),
  "/r1": hop("/r2", 50),
  "/r2": hop("/r3", 900),
  "/r3": hop(LOGIN, 30),
  "/authsvc": SIGN_IN,
};

describe.skipIf(!executablePath)("identifier-first sign-in behind redirects", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function open(): Promise<{ page: Page; tabs: Tabs }> {
    const context = await browser.newContext();
    await context.route("**/*", (route) => {
      const body = PAGES[new URL(route.request().url()).pathname];
      return body === undefined ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ contentType: "text/html", body });
    });
    const page = await context.newPage();
    const tabs = createTabs(page as unknown as TabPage, (listener) => context.on("page", (p) => listener(p as unknown as TabPage)));
    return { page, tabs };
  }
  const options = { signal: new AbortController().signal, pollMs: 100, formWaitMs: 2500, settleMs: 100 };
  const untouched = async (page: Page) => {
    expect(await page.evaluate(() => sessionStorage.getItem("writes"))).toBeNull();
    expect(await page.inputValue("#id")).toBe("");
    expect(await page.isChecked("#remember")).toBe(false);
  };

  it("the look says sign-in, with no error", { timeout: 60_000 }, async () => {
    const { page } = await open();
    const result = await lookAtForm(page as unknown as PageLike, JOB, options);
    expect(result).toEqual({ coverage: "not_readable", code: "SIGN_IN", questions: [] });
    await untouched(page);
  });

  it("the look reads again when the page is replaced under it", { timeout: 60_000 }, async () => {
    const { page } = await open();
    let lost = 3;
    const flaky = new Proxy(page as unknown as PageLike, {
      get: (target, key) =>
        key === "evaluate"
          ? (fn: (a: unknown) => unknown, arg: unknown) => {
              if (lost-- > 0) return Promise.reject(new Error("page.evaluate: Execution context was destroyed, most likely because of a navigation"));
              return (page.evaluate as unknown as (f: unknown, a: unknown) => Promise<unknown>).call(page, fn, arg);
            }
          : Reflect.get(target, key).bind(target),
    });
    expect((await lookAtForm(flaky, JOB, options)).code).toBe("SIGN_IN");
  });

  it("the look follows a new window to the sign-in", { timeout: 60_000 }, async () => {
    const { tabs, page } = await open();
    const result = await lookAtForm(tabs.page, "https://careers.example.test/popup", { ...options, tabs });
    expect(result).toEqual({ coverage: "not_readable", code: "SIGN_IN", questions: [] });
    await untouched(page.context().pages()[1]!);
  });

  it("the run hands over at once, and goes back to the job after the user signed in elsewhere", { timeout: 60_000 }, async () => {
    const { page } = await open();
    const events: string[] = [];
    const resume = resumeDataSchema.parse({ schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" }, links: [] } });
    const ctx: FillerContext = {
      page: page as unknown as PageLike, jobUrl: JOB, signal: options.signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}), resume: null },
      log: (event, data) => void events.push(JSON.stringify({ event, ...data })),
    };
    const run = createGenericFiller({ settlePauseMs: 0, pollMs: 100, formWaitMs: 2500, settleLoadMs: 1000, settleIdleMs: 500 }).run(ctx)[Symbol.asyncIterator]();
    const next = async () => {
      for (;;) {
        const { value } = await run.next();
        const result = value as StepResult;
        if (result.kind === "NEEDS_HUMAN") return result;
      }
    };
    const first = await next();
    expect(first.reason).toBe("LOGIN_REQUIRED");
    expect(first.detail).toContain("needs you to sign in (login.example.test)");
    expect(await first.isResolved(page as unknown as PageLike)).toBe(false);
    await untouched(page);
    expect(events.join("\n")).not.toContain("generic.field");

    // The user signs in and lands on their account page: the job is opened again, which leads to the sign-in once more.
    PAGES["/home"] = landing('<a href="/profile">My profile</a>');
    await page.goto("https://careers.example.test/home");
    expect(await first.isResolved(page as unknown as PageLike)).toBe(true);
    const second = await next();
    expect(second.reason).toBe("LOGIN_REQUIRED");
    expect(events.join("\n")).toContain("agent.return");
  });

  it("goes on to a fuller text when the first description box is only a blurb", async () => {
    const { page } = await open();
    await page.setContent(`<div class="description">${"A short blurb. ".repeat(16)}</div><main>${"Requirements: three years of TypeScript. ".repeat(12)}</main>`);
    await page.evaluate(() => ((window as unknown as { __name: (f: unknown) => unknown }).__name = (f) => f));
    const text = await page.evaluate(extractJobDescription, { selectors: ['[class*="description"]', "main"], bodyFallback: true, min: 200, usable: 300, max: 5000 });
    expect(text).toContain("Requirements");
  });
});
