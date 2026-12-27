import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller } from "../generic-filler";
import type { FillerContext, PageLike, StepResult } from "../types";

/** Agreement boxes the user's permissions cover: an Oracle-style email page and a certification beside a box. Imitation markup, no network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [],
  education: [],
});
const answers: CandidateAnswers = { ...buildCandidateAnswers(resume, {}), autoAcknowledge: true, autoCertify: true };
const fast = { settlePauseMs: 0, parsePauseMs: 50, pollMs: 50, formWaitMs: 900, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 300, optionWaitMs: 500, fieldTimeoutMs: 1500 };

const ORACLE = `<!doctype html><title>Software Engineer - Apply</title><meta charset="utf-8">
<h1>Software Engineer</h1>
<div id="one"><form onsubmit="return false">
<label for="email">Email Address*</label><input id="email" type="email" required>
<div><input id="legal" type="checkbox" required><label for="legal">I agree with the <a href="/terms">terms and conditions</a></label></div>
<button type="button" id="next">Next</button></form></div>
<div id="two" hidden><h2>Confirm your identity</h2><p>We sent a code to your email.</p><label for="code">Verification Code*</label><input id="code" autocomplete="one-time-code" required><button type="button">Verify</button></div>
<script>
window.agreed = false;
next.onclick = () => { if (!legal.checked || !email.value) return; window.agreed = true; one.hidden = true; two.hidden = false; };
</script>`;

const certification = (more: string) => `<!doctype html><title>Apply</title><meta charset="utf-8">
<h1>Software Engineer</h1><form onsubmit="return false">
<label for="first">First Name*</label><input id="first" required>
<label for="last">Last Name*</label><input id="last" required>
<label for="email">Email*</label><input id="email" type="email" required>
<fieldset><div class="field"><input id="ack" type="checkbox" required><label for="ack">I Acknowledge</label>
<div class="description">I hereby certify that all information I have provided in this application is true, complete and correct to the best of my knowledge. I understand that any misrepresentation, omission or falsification may disqualify me from further consideration for employment or may result in termination of employment if discovered at a later date.${more}</div></div></fieldset>
<button type="submit">Submit application</button></form>`;

describe.skipIf(!executablePath)("agreement boxes under the user's permissions", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  const run = async (html: string) => {
    const tab = await browser.newPage();
    await tab.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
    const events: string[] = [];
    const ctx: FillerContext = {
      page: tab satisfies PageLike,
      jobUrl: "https://careers.acme.test/job/1/apply",
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: { name: "r.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") } },
      report: () => {},
      log: (event, data) => void events.push(JSON.stringify({ event, ...data })),
    };
    let first: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      first = result;
      break;
    }
    return { tab, first, log: `${events.join("\n")}\n${first?.reason}: ${first?.detail}` };
  };

  it("ticks a plain terms box, goes on, and stops at the emailed code", { timeout: 60_000 }, async () => {
    const { tab, log } = await run(ORACLE);
    expect(await tab.evaluate(() => (window as unknown as { agreed: boolean }).agreed), log).toBe(true);
    expect(await tab.inputValue("#code"), log).toBe("");
    await tab.close();
  });

  it("ticks 'I Acknowledge' beside a plain certification", { timeout: 60_000 }, async () => {
    const { tab, log } = await run(certification(""));
    expect(await tab.isChecked("#ack"), log).toBe(true);
    await tab.close();
  });

  it("leaves it when the text asks for more", { timeout: 60_000 }, async () => {
    const { tab, log } = await run(certification(" I also authorize a background check."));
    expect(await tab.isChecked("#ack"), log).toBe(false);
    await tab.close();
  });
});
