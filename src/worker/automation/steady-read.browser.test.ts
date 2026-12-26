import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { readAshbyFields } from "./ashby-filler";
import { createGenericFiller, scan } from "./generic-filler";
import { GenericActor } from "./generic/actions";
import { challengeShowing, confirmationShown, loginWall, readFormFields } from "./greenhouse-filler";
import { readLeverFields } from "./lever-filler";
import { visibleText } from "./mail-code";
import { withValues } from "./recheck";
import { isSiteBlocked } from "./site-blocked";
import { bindReadSignal, steadyRead } from "./steady-read";
import type { FillerContext, LocatorLike, PageLike, StepResult } from "./types";

/** A page that replaces itself in the middle of a read or right after a click, on a real Chrome DOM. No network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const HOST = "https://careers.example.test";
const doc = (body: string) => `<!doctype html><title>Apply</title><main>${body}</main>`;
const count = (key: string) => `sessionStorage.setItem('${key}', Number(sessionStorage.getItem('${key}')) + 1)`;
const name = (more = "") => `<form onsubmit="return false"><label for="n">Full name</label><input id="n" name="n" type="text" required ${more}>
  <label for="e">Email</label><input id="e" name="e" type="email" required>`;
const PAGES: Record<string, string> = {
  "/before": doc("<p>Before</p>"),
  "/greenhouse": doc('<form id="application-form"><label for="a">After swap</label><input id="a" type="text"></form>'),
  "/ashby": doc('<div class="ashby-application-form-field-entry _fieldEntry_1"><label class="ashby-application-form-question-title" for="a">After swap</label><input id="a" type="text"></div>'),
  "/lever": doc('<form id="application-form"><ul><li class="application-question"><label><div class="application-label">After swap</div><div class="application-field"><input type="text" name="name"></div></label></li></ul></form>'),
  "/generic": doc('<form><label for="a">After swap</label><input id="a" type="text" value="kept"></form>'),
  // Next really navigates.
  "/p1": doc(`${name()}<button type="button" onclick="${count("next")}; location.assign('/p2')">Next</button></form>`),
  "/p2": doc('<h1>Review your application</h1><form onsubmit="return false"><label for="c">City</label><input id="c" type="text"><label for="s">State</label><input id="s" type="text"><button type="submit">Submit application</button></form>'),
  // Typing the name sends the page elsewhere, before Next can be pressed.
  "/self": doc(`${name(`oninput="location.replace('/p2')"`)}<button type="button" onclick="${count("next")}">Next</button></form>`),
};

describe.skipIf(!executablePath)("the page is replaced under the filler", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function open(path: string): Promise<Page> {
    const context = await browser.newContext();
    await context.route("**/*", (route) => {
      const body = PAGES[new URL(route.request().url()).pathname];
      return body === undefined ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ contentType: "text/html", body });
    });
    const page = await context.newPage();
    await page.goto(`${HOST}${path}`);
    return page;
  }

  const evaluate = (page: Page) => page.evaluate.bind(page) as unknown as (f: unknown, a: unknown) => Promise<unknown>;
  /** The first in-page call that `when` picks is lost to a real navigation, with Chrome's own error. */
  function swapping(page: Page, to: string, when: (fn: string) => boolean = (fn) => fn !== "installNameShim" && fn !== "installDom") {
    const state = { swaps: 0 };
    const flaky = new Proxy(page as unknown as PageLike, {
      get: (target, key) =>
        key === "evaluate"
          ? (fn: { name: string }, arg: unknown) => {
              if (state.swaps === 0 && when(fn.name)) {
                state.swaps += 1;
                return page.evaluate((url) => new Promise(() => void setTimeout(() => location.assign(url), 0)), `${HOST}${to}`);
              }
              return evaluate(page)(fn, arg);
            }
          : Reflect.get(target, key).bind(target),
    });
    return { page: flaky, state };
  }

  it.each([
    ["greenhouse", "/greenhouse", readFormFields],
    ["ashby", "/ashby", readAshbyFields],
    ["lever", "/lever", readLeverFields],
  ] as const)("%s fields are read again from the new page", { timeout: 60_000 }, async (_ats, to, read) => {
    const f = swapping(await open("/before"), to);
    const fields = await read(f.page, true);
    expect(f.state.swaps).toBe(1);
    expect(fields.map((x) => x.label.replace("*", "").trim())).toEqual(["After swap"]);
  });

  it("so are the agent loop's scan and the values", { timeout: 60_000 }, async () => {
    const f = swapping(await open("/before"), "/generic");
    const s = await scan(f.page, true);
    expect(s.fields.map((x) => x.label)).toEqual(["After swap"]);
    const again = swapping(await open("/generic"), "/generic");
    await scan(again.page, false).catch(() => undefined);
    const held = await scan(again.page, true);
    const values = swapping(await open("/generic"), "/generic", (fn) => fn === "readFieldValues");
    await scan(values.page, true);
    // The new document has no tags from the old scan: nothing is read, and nothing throws.
    expect((await withValues(values.page, held.fields)).map((x) => x.label)).toEqual(["After swap"]);
    expect(values.state.swaps).toBe(1);
  });

  it("and the blocker, confirmation, block-page and code reads", { timeout: 60_000 }, async () => {
    const reads: Array<[(p: PageLike) => Promise<unknown>, (fn: string) => boolean]> = [
      [(p) => challengeShowing(p), () => true],
      [(p) => confirmationShown(p), () => true],
      [(p) => loginWall(p), () => true],
      [(p) => isSiteBlocked(p), () => true],
      [(p) => visibleText(p), () => true],
    ];
    for (const [read, when] of reads) {
      const page = await open("/before");
      const f = swapping(page, "/generic", when);
      // Those that only use content() and locators are swapped there instead.
      let lost = 1;
      const flaky = new Proxy(f.page, {
        get: (target, key) =>
          key === "content" || key === "locator"
            ? (...args: unknown[]) => {
                if (lost-- > 0) {
                  if (key === "content") return Promise.reject(new Error("page.content: Unable to retrieve content because the page is navigating and changing the content."));
                  return { count: () => Promise.reject(new Error("locator.count: Execution context was destroyed, most likely because of a navigation")) } as unknown as LocatorLike;
                }
                return (Reflect.get(target, key) as (...a: unknown[]) => unknown).apply(target, args);
              }
            : Reflect.get(target, key),
      });
      await expect(read(flaky)).resolves.toBeDefined();
    }
  });

  it("gives up after three reads, and at once when the run is cancelled", { timeout: 60_000 }, async () => {
    const page = (await open("/before")) as unknown as PageLike;
    let tries = 0;
    const lost = async () => {
      tries += 1;
      throw new Error("Execution context was destroyed");
    };
    await expect(steadyRead(page, () => steadyRead(page, lost))).rejects.toThrow("destroyed");
    expect(tries).toBe(3);
    const stop = new AbortController();
    bindReadSignal(page, stop.signal);
    tries = 0;
    setTimeout(() => stop.abort(new Error("cancelled")), 50);
    await expect(steadyRead(page, lost)).rejects.toThrow("cancelled");
    expect(tries).toBe(1);
    tries = 0;
    await expect(steadyRead(page, async () => { tries += 1; throw new Error("boom"); }, { signal: new AbortController().signal })).rejects.toThrow("boom");
    expect(tries).toBe(1);
  });

  it("a click that loses the page to its own navigation counts as made, once", { timeout: 60_000 }, async () => {
    const page = await open("/p1");
    let clicks = 0;
    const flaky = new Proxy(page as unknown as PageLike, {
      get: (target, key) =>
        key === "locator"
          ? (selector: string) => {
              const real = page.locator(selector);
              return {
                click: async () => {
                  clicks += 1;
                  await real.click();
                  throw new Error("locator.click: Execution context was destroyed, most likely because of a navigation");
                },
              } as unknown as LocatorLike;
            }
          : Reflect.get(target, key).bind(target),
    });
    const next = (await scan(flaky, true)).controls.find((c) => c.text === "Next")!;
    await new GenericActor(flaky, { fieldTimeoutMs: 5000, optionWaitMs: 500, sleep: async () => {} }).clickControl(next.selector);
    expect(clicks).toBe(1);
  });

  async function firstHandoff(page: Page, pageLike: PageLike, path: string) {
    const resume = resumeDataSchema.parse({ schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" }, links: [] } });
    const signal = new AbortController().signal;
    const ctx: FillerContext = {
      page: pageLike, jobUrl: `${HOST}${path}`, signal, log: () => undefined,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}), resume: null },
    };
    const filler = createGenericFiller({ settlePauseMs: 0, pollMs: 100, formWaitMs: 2500, settleLoadMs: 1000, settleIdleMs: 500 });
    for await (const step of filler.run(ctx) as AsyncIterable<StepResult>) {
      if (step.kind === "NEEDS_HUMAN") return { step, url: page.url(), next: await page.evaluate(() => Number(sessionStorage.getItem("next"))) };
    }
    throw new Error("no handoff");
  }

  it("right after Next, the run reads the next page again and presses nothing twice", { timeout: 60_000 }, async () => {
    const page = await open("/p1");
    let pressed = false;
    let lost = 1;
    const flaky = new Proxy(page as unknown as PageLike, {
      get: (target, key) => {
        if (key === "evaluate")
          return (fn: { name: string }, arg: unknown) => {
            if (pressed && fn.name === "scanPage" && lost-- > 0)
              return page.evaluate(() => new Promise(() => void setTimeout(() => location.reload(), 0)));
            return evaluate(page)(fn, arg);
          };
        if (key === "locator")
          return (selector: string) => {
            const real = page.locator(selector);
            return new Proxy(real, { get: (l, k) => (k === "click" ? async () => ((pressed = true), l.click()) : Reflect.get(l, k).bind(l)) });
          };
        return Reflect.get(target, key).bind(target);
      },
    });
    const r = await firstHandoff(page, flaky, "/p1");
    expect(r.step.reason).toBe("FINAL_REVIEW");
    expect(r.url).toBe(`${HOST}/p2`);
    expect(r.next).toBe(1);
    expect(lost).toBeLessThan(1);
  });

  it("a page that moves while it is being filled is looked at again, not acted on", { timeout: 60_000 }, async () => {
    const page = await open("/self");
    const r = await firstHandoff(page, page as unknown as PageLike, "/self");
    expect(r.url).toBe(`${HOST}/p2`);
    expect(r.next).toBe(0);
    // Nothing on the page it landed on was filled, so it is not called filled, review page or not.
    expect(r.step.reason).toBe("UNKNOWN_FIELD");
  });
});
