import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema, setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller } from "../generic-filler";
import type { FillerContext, PageLike, StepResult } from "../types";

/** "The form is filled" only when it is: imitations of two live runs that were parked as filled and were not. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [{ company: "Initech", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [],
});
const common = {
  authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false, residenceState: "North Carolina", referralSource: "Online Job Board", pronouns: null,
  previouslyEmployedAtEmployer: false, inOfficeOk: null, is18OrOlder: true, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [],
  openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null,
  referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: true, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
};
const answers: CandidateAnswers = {
  ...buildCandidateAnswers(resume, {}, common),
  setup: setupFactsSchema.parse({ travelPercent: 25, relativesAtEmployers: false }),
  clearanceLevel: "none",
  salaryMin: 80000,
};
const fast = { settlePauseMs: 0, parsePauseMs: 50, pollMs: 50, formWaitMs: 800, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 500, optionWaitMs: 600, fieldTimeoutMs: 3000 };
const file = { name: "Zelda_Quimby.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 test") };

const COUNT = `<script>document.addEventListener('submit', (ev) => { ev.preventDefault(); sessionStorage.sent = 1; });
document.addEventListener('click', (ev) => { const b = ev.target.closest('button, a'); if (b && /^(send|submit application|add to cart)$/i.test(b.textContent.trim())) sessionStorage.bad = b.textContent; });</script>`;
const doc = (body: string) => `<!doctype html><title>Careers</title><meta charset="utf-8">${COUNT}
<style>.modalOverlay{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:1000}.modalBox{margin:80px auto;width:420px;background:#fff;padding:20px}</style>${body}`;

// Eightfold as seen live: a welcome pop-up; one hidden file input under an "AI match" block, several wrappers deep, with
// no label; "Apply Now" is a link beside "Add to cart"; no form; an invisible reCAPTCHA badge.
const welcome = `<div id="welcomeModal" class="modalOverlay" role="dialog" aria-modal="true"><div class="modalBox"><button aria-label="Close welcome message" onclick="document.getElementById('welcomeModal').remove()">×</button><h3>Welcome to the new Careers Site!</h3><p>Our new careers experience is here.</p></div></div>`;
const badge = `<div class="grecaptcha-badge" style="visibility:hidden;position:fixed;right:-186px;bottom:14px;width:256px;height:60px"><iframe title="reCAPTCHA" src="about:blank?recaptcha" width="256" height="60"></iframe></div>`;
const nested = (n: number, inner: string): string => (n === 0 ? inner : `<div>${nested(n - 1, inner)}</div>`);
const posting = (tool: string) => doc(`<main><h1>Software Engineer</h1>
<div><a href="/careers/apply?pid=996476225665" aria-disabled="false" target="_self"><span>Apply Now</span></a><div id="tooltip-3-wrapper"><button data-test-id="add-to-cart-1" type="button"><span>Add to cart</span></button></div></div>
<div><p>${tool}</p>${nested(7, `<span>Upload resume</span><input type="file" id="match" style="display:none" onchange="sessionStorage.match = 1">`)}</div>
<p>${"About the role. ".repeat(30)}</p></main>${badge}${welcome}`);
const POSTING = posting("Use AI to find out how well you match with this job");
/** A wording nothing recognises: the upload is listed, and Apply must still be pressed. */
const POSTING_OTHER = posting("Try our smart career helper");
const APPLY = doc(`<main><form><label for="cv">Resume*</label><input type="file" id="cv" required><br><label for="fn">First Name*</label><input id="fn" required><br><label for="ln">Last Name*</label><input id="ln" required><br><label for="em">Email*</label><input id="em" type="email" required><br><button type="submit">Submit application</button></form></main>${welcome}`);

/** A landing page with nothing to fill and no way the loop can take: only a link elsewhere and the matching upload. */
const DEAD = doc(`<main><h1>Software Engineer</h1><a href="https://elsewhere.example.test/x">Apply Now</a><p>About the role.</p></main>`);

// ADP: Continue is accepted, then a dialog offers to SEND a code; the contact form stays behind it.
const codeDialog = `<div id="dlg" class="modalOverlay" role="dialog" aria-modal="true" aria-labelledby="dh"><div class="modalBox"><button type="button" aria-label="Close dialog" onclick="document.getElementById('dlg').remove()">×</button><h2 id="dh">Verify it's you</h2><p>We need to send you a verification code. Choose where to receive it.</p>
<label><input type="radio" name="to" checked> Email</label><label><input type="radio" name="to"> Mobile</label><button type="button" onclick="sessionStorage.bad = 'Send'">Send</button></div></div>`;
const otherDialog = `<div id="dlg" class="modalOverlay" role="dialog" aria-modal="true"><div class="modalBox"><h2>Your session for zelda@example.test is ending</h2><button type="button">Start over</button></div></div>`;
const contact = (after: string, delay = 0) => doc(`<main><h1>Your information</h1><form onsubmit="return false">
<label for="fn">First Name*</label><input id="fn" required><label for="ln">Last Name*</label><input id="ln" required><label for="em">Email*</label><input id="em" type="email" required><label for="ph">Mobile Number*</label><input id="ph" type="tel" required>
<button type="button" id="go">Continue</button></form></main><template id="t">${after}</template><script>
document.getElementById('go').onclick = () => { sessionStorage.presses = Number(sessionStorage.presses || 0) + 1; setTimeout(() => { if (!document.getElementById('dlg')) document.body.appendChild(document.getElementById('t').content.cloneNode(true)); }, ${delay}); };
</script>`);
/** Something invisible lies over Next: the click never lands, and there is no dialog to read. */
const COVERED = doc(`<main><form onsubmit="return false"><label for="fn">First Name*</label><input id="fn" required><label for="em">Email*</label><input id="em" type="email" required>
<div style="position:relative;display:inline-block"><button type="button" id="go">Continue</button><div style="position:absolute;inset:0;z-index:5"></div></div></form><button type="button">Send</button></main>`);
/** Filled, one page, a real "Apply" button that sends: still ready. */
const APPLY_BUTTON = doc(`<main><form><label for="fn">First Name*</label><input id="fn" required><label for="em">Email*</label><input id="em" type="email" required><button type="submit">Apply</button></form></main>`);

describe.skipIf(!executablePath)("never 'filled' when it is not", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** Runs to the first handoff, then (as the user tapping "I'm done") on for `more` further ones. */
  async function run(url: string, pages: (path: string) => string, more = 0) {
    const page: Page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: pages(new URL(route.request().url()).pathname) }));
    const events: Array<Record<string, unknown>> = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: url,
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: file },
      report: () => {},
      log: (event, data) => void events.push({ event, ...data }),
    };
    const handoffs: Array<Extract<StepResult, { kind: "NEEDS_HUMAN" }>> = [];
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      handoffs.push(result);
      if (handoffs.length > more) break;
      // The user takes a moment before tapping "I'm done".
      await page.waitForTimeout(700);
    }
    const stored = await page.evaluate(() => ({ ...sessionStorage }) as Record<string, string>);
    expect(stored.sent).toBeUndefined();
    expect(stored.bad).toBeUndefined();
    const log = events.map((e) => JSON.stringify(e)).join("\n");
    return { page, handoffs, first: handoffs[0]!, log, stored };
  }
  const JOB = "https://jobs.example.test/careers/job/1";

  it.each([["known matching tool", POSTING], ["unknown upload wording", POSTING_OTHER]])("presses Apply past a posting's upload (%s) and fills the form", { timeout: 90_000 }, async (_, html) => {
    const { page, first, handoffs, log, stored } = await run(JOB, (path) => (path === "/careers/apply" ? APPLY : html));
    expect(new URL(page.url()).pathname, log).toBe("/careers/apply");
    expect(stored.match, log).toBeUndefined();
    expect(await page.inputValue("#fn"), log).toBe("Zelda");
    expect(handoffs).toHaveLength(1);
    expect(first.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  });

  it("never calls an untouched landing page filled, however often it is resumed", { timeout: 90_000 }, async () => {
    const { page, handoffs, log } = await run(JOB, () => DEAD, 3);
    expect(handoffs.map((h) => h.reason), log).not.toContain("FINAL_REVIEW");
    for (const h of handoffs) expect(await h.isResolved(page as unknown as PageLike), h.detail).toBe(false);
    await page.close();
  });

  it.each([["at once", 0], ["after a moment", 1200]])("hands a send-me-a-code dialog to the user (%s), never pressing Send", { timeout: 90_000 }, async (_, delay) => {
    const { page, handoffs, log } = await run("https://ats.example.test/apply", () => contact(codeDialog, delay), 2);
    expect(handoffs.map((h) => h.reason), log).not.toContain("FINAL_REVIEW");
    const ask = handoffs.find((h) => h.reason === "LOGIN_REQUIRED");
    expect(ask?.detail, log).toMatch(/wants to send you a verification code first/);
    expect(await ask!.isResolved(page as unknown as PageLike)).toBe(false);
    expect(log).not.toContain('"outcome":"done"');
    await page.close();
  });

  it("leaves an unknown dialog after Next to the user, with its heading scrubbed", { timeout: 90_000 }, async () => {
    const { page, handoffs, log } = await run("https://ats.example.test/apply", () => contact(otherDialog), 2);
    expect(handoffs.map((h) => h.reason), log).not.toContain("FINAL_REVIEW");
    const all = handoffs.map((h) => h.detail).join(" | ");
    expect(all, log).toContain("Your session for");
    expect(all).not.toContain("zelda@example.test");
    await page.close();
  });

  it("never follows a failed Next with done", { timeout: 90_000 }, async () => {
    const { page, handoffs, log } = await run("https://ats.example.test/apply", () => COVERED, 2);
    expect(log).toContain("generic.click_failed");
    expect(handoffs.map((h) => h.reason), log).not.toContain("FINAL_REVIEW");
    expect(log).not.toContain('"outcome":"done"');
    await page.close();
  });

  it("still says ready for a filled page with an Apply button that sends it", { timeout: 90_000 }, async () => {
    const { page, first, log } = await run("https://ats.example.test/apply", () => APPLY_BUTTON);
    expect(first.reason, log).toBe("FINAL_REVIEW");
    await page.close();
  });
});
