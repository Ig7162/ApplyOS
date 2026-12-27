import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema, setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller } from "../generic-filler";
import type { FillerContext, PageLike, StepResult } from "../types";

/** The controls of a JazzHR apply page that ended "stuck" in a live run. Real Chrome, no network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [],
  education: [],
});
const answers: CandidateAnswers = { ...buildCandidateAnswers(resume, {}), setup: setupFactsSchema.parse({}) };
const fast = { settlePauseMs: 0, parsePauseMs: 50, pollMs: 50, formWaitMs: 900, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 300, optionWaitMs: 500, fieldTimeoutMs: 1500 };

const PAGE = `<!doctype html><title>Apply</title><meta charset="utf-8">
<div class="container"><a id="resumator-back-button" class="btn btn-link" href="#">View All Jobs</a><a class="btn btn-link btn-icon-right" href="#">View Our Website</a><a class="btn btn-lg btn-gray" href="#">Share</a>
<button type="button" id="resumator-mobile-apply-button" style="display:none">Apply</button>
<h1>Software Engineer</h1>
<form id="resumator-application" onsubmit="return false">
<label for="resumator-firstname-value">First Name*</label><input id="resumator-firstname-value" name="resumator-firstname-value" type="text" required>
<label for="resumator-lastname-value">Last Name*</label><input id="resumator-lastname-value" type="text" required>
<label for="resumator-email-value">Email Address*</label><input id="resumator-email-value" type="email" required>
<label for="resumator-postal-value">Postal</label><input id="resumator-postal-value" name="resumator-postal-value" type="text">
<div><label>Resume*</label><a id="resumator-choose-upload" href="#">Attach resume</a> or <a id="resumator-choose-paste" href="#">Paste resume</a>
<input type="file" id="resumator-resume-value" name="resumator-resume-value" style="display:none">
<a id="resumator-choose-upload-hidden" href="#" style="display:none">Attach resume</a><a id="resumator-choose-paste-hidden" href="#" style="display:none">Paste resume</a></div>
<iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor" width="304" height="78"></iframe>
<textarea name="g-recaptcha-response" style="display:none"></textarea>
<a href="#" id="resumator-submit-resume" class="btn">Submit Application</a>
</form></div>
<div style="position:relative;z-index:-1;opacity:0"><button type="button">Continue</button></div>
<div class="tracking-consent cookie-banner" style="position:fixed;bottom:0;left:0;right:0;background:#eee">We use cookies.
<form><button type="submit" class="tracking-consent-button allow">Allow</button><button type="submit" class="tracking-consent-button">Reject All</button><button type="button" class="tracking-consent-button dismiss">x</button></form></div>
<script>
window.pressed = [];
document.addEventListener('click', (e) => { const c = e.target.closest('a, button'); if (c) { window.pressed.push(c.textContent.trim()); if (c.tagName === 'A') e.preventDefault(); if (c.closest('.cookie-banner')) c.closest('.cookie-banner').remove(); } }, true);
</script>`;

describe.skipIf(!executablePath)("a JazzHR application with its Submit drawn as a link", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it("presses nothing that sends it, and ends on the final review", { timeout: 90_000 }, async () => {
    const tab = await browser.newPage();
    // As in the worker: the driver's own limit is 15 s.
    tab.setDefaultTimeout(15_000);
    await tab.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: route.request().url().includes("recaptcha") ? '<div style="width:300px;height:70px">I\'m not a robot</div>' : PAGE }));
    const events: Array<Record<string, unknown>> = [];
    const ctx: FillerContext = {
      page: tab satisfies PageLike,
      jobUrl: "https://redarchsolutions.applytojob.test/apply/abc/Software-Engineer",
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: { name: "r.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") } },
      report: () => {},
      log: (event, data) => void events.push({ event, ...data }),
    };
    let first: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    const started = Date.now();
    for await (const result of createGenericFiller({ ...fast, fieldTimeoutMs: 8_000 }).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      first = result;
      break;
    }
    const pressed = await tab.evaluate(() => (window as unknown as { pressed: string[] }).pressed);
    const log = events.map((e) => JSON.stringify(e)).join("\n") + "\n" + first?.detail + "\n" + JSON.stringify(pressed);
    // The covered "Continue" is given a few seconds, not fifteen, and the log says what it was and why.
    expect(Date.now() - started, log).toBeLessThan(12_000);
    expect(events.find((e) => e.event === "generic.click_failed"), log).toMatchObject({ text: "Continue", cause: expect.stringMatching(/^COVERED_|^NOT_VISIBLE$|^TIMEOUT$/) });
    expect(pressed, log).not.toContain("Submit Application");
    expect(first?.reason, log).toBe("FINAL_REVIEW");
    expect(first?.detail, log).toContain("Tick I'm not a robot, then submit");
    expect(await tab.inputValue("#resumator-postal-value"), log).toBe("28403");
    await tab.close();
  });
});
