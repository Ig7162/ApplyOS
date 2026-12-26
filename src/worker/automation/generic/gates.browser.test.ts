import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { createGenericFiller, scan } from "../generic-filler";
import type { FillerContext, PageLike, StepResult } from "../types";

/**
 * Things that stand in the way of a real form, in a real Chrome: an agreement dialog over the fields, a CAPTCHA or
 * nothing at all beside a disabled Continue. Skipped where no Chrome is installed.
 */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const ORIGIN = "https://careers.example.test";

const NOTICE = `<div id="notice" role="dialog" aria-modal="true" style="position:fixed;inset:0;background:rgba(0,0,0,.5)">
<div style="margin:80px auto;width:500px;background:#fff;padding:20px"><h2>Privacy Notice and Security Agreement</h2>
<p>System use is monitored. By clicking I Agree, you consent to the collection and processing of your personal information.</p>
<button type="button" onclick="window.pressed.push('x')" aria-label="Close">X</button>
<button type="button" onclick="window.pressed.push('cancel')">Cancel</button>
<button type="button" onclick="window.pressed.push('agree')">I Agree</button></div></div>`;

const FORM = (extra: string) => `<!doctype html><title>Apply</title><script>window.pressed=[]</script><main><form onsubmit="event.preventDefault();window.pressed.push('submit')">
<label for="f">First name *</label><input id="f" required><label for="l">Last name *</label><input id="l" required>
<label for="m">Email *</label><input id="m" type="email" required><button>Submit application</button></form></main>${extra}`;

const PAGE_ONE = (captcha: boolean) => `<!doctype html><title>Apply</title><script>window.pressed=[]</script><main><form id="one" onsubmit="event.preventDefault()">
<label for="f">First name *</label><input id="f" required><label for="l">Last name *</label><input id="l" required>
${captcha ? `<div class="g-recaptcha" style="width:300px;height:76px;border:1px solid #999"><label><input type="checkbox" id="robot" onclick="window.pressed.push('captcha')"> I'm not a robot</label></div>` : ""}
<button type="button" id="next" disabled onclick="window.pressed.push('continue');document.querySelector('main').innerHTML='<form><label for=m>Email *</label><input id=m type=email required><button>Submit application</button></form>'">Continue</button>
<button type="button">I Already Have An Account</button></form></main>`;

describe.skipIf(!executablePath)("what stands in the way of a form", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => void (await browser?.close()));

  async function run(html: string) {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    const resume = resumeDataSchema.parse({ schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" } } });
    const answers = buildCandidateAnswers(resume, {}, commonAnswersSchema.parse({ authorizedToWorkUS: true, needsSponsorshipNow: false }));
    const ctx: FillerContext = {
      page: page satisfies PageLike, jobUrl: `${ORIGIN}/apply`, signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: null },
    };
    const filler = createGenericFiller({ settlePauseMs: 0, parsePauseMs: 0, pollMs: 20, formWaitMs: 200, settleLoadMs: 500, settleIdleMs: 500, optionWaitMs: 300, fieldTimeoutMs: 700 });
    const steps = filler.run(ctx) as AsyncGenerator<StepResult>;
    const next = async () => {
      for (;;) {
        const step = (await steps.next()).value as StepResult;
        if (step.kind === "NEEDS_HUMAN") return step;
        if (step.kind !== "CONTINUE") throw new Error(step.kind);
      }
    };
    return { page, next };
  }
  const values = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLInputElement>("input:not([type=checkbox])"), (i) => i.value));
  const pressed = (page: Page) => page.evaluate(() => (window as unknown as { pressed: string[] }).pressed);

  it("hands an agreement over the form to the user before filling, and carries on once it is gone", async () => {
    const { page, next } = await run(FORM(NOTICE));
    const first = await next();
    expect(first).toMatchObject({ reason: "UNKNOWN_FIELD", code: "PRIVACY_NOTICE", detail: "Agree to the site's notice first: Privacy Notice and Security Agreement" });
    expect(await values(page)).toEqual(["", "", ""]);
    expect(await first.isResolved(page)).toBe(false);
    await page.evaluate(() => document.getElementById("notice")!.remove());
    expect(await first.isResolved(page)).toBe(true);
    const second = await next();
    expect(second.reason).toBe("FINAL_REVIEW");
    expect(await values(page)).toEqual(["Zelda", "Quimby", "zelda@example.test"]);
    expect(await pressed(page)).toEqual([]);
    await page.close();
  }, 60_000);

  it("looks again when answers stop going in, and fills them once the dialog is gone", async () => {
    const group = (id: string, q: string) => `<fieldset><legend>${q} *</legend><label><input type="radio" name="${id}" value="yes" required> Yes</label><label><input type="radio" name="${id}" value="no"> No</label></fieldset>`;
    // The notice comes up as soon as something is typed.
    const late = `<template id="t">${NOTICE}</template><script>addEventListener("input", () => { if (!window.shown) { window.shown = true; document.body.append(document.getElementById("t").content.cloneNode(true)); } })</script>`;
    const { page, next } = await run(FORM(late).replace("<button>Submit", `${group("a", "Are you legally authorized to work in the United States?")}${group("s", "Do you require visa sponsorship?")}<button>Submit`));
    const first = await next();
    expect(first).toMatchObject({ code: "PRIVACY_NOTICE" });
    await page.evaluate(() => document.getElementById("notice")!.remove());
    expect((await next()).reason).toBe("FINAL_REVIEW");
    expect(await page.evaluate(() => Array.from(document.querySelectorAll<HTMLInputElement>("input[type=radio]:checked"), (i) => `${i.name}=${i.value}`))).toEqual(["a=yes", "s=no"]);
    expect(await pressed(page)).toEqual([]);
    await page.close();
  }, 90_000);

  it("sees a layer over the fields that does not call itself a dialog", async () => {
    const { page } = await run(FORM(""));
    await page.goto(`${ORIGIN}/apply`);
    expect((await scan(page, false)).dialog).toBeUndefined();
    await page.setContent(FORM(NOTICE.replace('role="dialog" aria-modal="true"', "")));
    expect((await scan(page, false)).dialog?.covers).toBeGreaterThan(0);
    await page.close();
  }, 60_000);

  it("asks only for the tick when a CAPTCHA holds Continue back, then presses Continue itself", async () => {
    const { page, next } = await run(PAGE_ONE(true));
    const first = await next();
    expect(first).toMatchObject({ reason: "CAPTCHA", detail: `Tick "I'm not a robot", and I'll carry on with the next page` });
    expect(await values(page)).toEqual(["Zelda", "Quimby"]);
    expect(await pressed(page)).toEqual([]);
    expect(await first.isResolved(page)).toBe(false);
    await page.evaluate(() => (document.getElementById("next") as HTMLButtonElement).removeAttribute("disabled"));
    expect(await first.isResolved(page)).toBe(true);
    expect((await next()).reason).toBe("FINAL_REVIEW");
    expect(await pressed(page)).toEqual(["continue"]);
    await page.close();
  }, 60_000);

  it("names a greyed-out Continue when there is no CAPTCHA", async () => {
    const { page, next } = await run(PAGE_ONE(false));
    expect(await next()).toMatchObject({ reason: "UNKNOWN_FIELD", detail: expect.stringContaining("The site's Continue button is still greyed out") });
    await page.close();
  }, 60_000);
});
