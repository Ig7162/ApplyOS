import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema, setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { createGenericFiller } from "../generic-filler";
import type { FillerContext, PageLike, StepResult } from "../types";

/** Imitations of the markup of real failed runs, on a real Chrome DOM. No network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [{ company: "Initech", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [{ institution: "UNC Wilmington", degree: "Bachelor's Degree", field: "Computer Science", startDate: "2023-08", endDate: "2026-12" }],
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


const Q = "Do you have founding engineering experience?";
const pair = (kind: "toggle" | "radio") =>
  kind === "toggle"
    ? `<div><button type="button" aria-pressed="false" onclick="pick(this)">Yes</button><button type="button" aria-pressed="false" onclick="pick(this)">No</button></div>`
    : `<div role="radiogroup" aria-label="${Q}"><div role="radio" aria-checked="false" tabindex="0" onclick="pick(this)">Yes</div><div role="radio" aria-checked="false" tabindex="0" onclick="pick(this)">No</div></div>`;
const site = (kind: "toggle" | "radio") => `<!doctype html><title>Careers</title><meta charset="utf-8"><main><form>
<label for="cv">Resume*</label><input type="file" id="cv" required><br>
<label for="fn">First Name*</label><input id="fn" required><label for="em">Email*</label><input id="em" type="email" required>
<div><p>${Q} *</p>${pair(kind)}</div><button type="submit">Submit application</button></form></main>
<script>
document.addEventListener('submit', (e) => { e.preventDefault(); sessionStorage.sent = 1; });
function pick(b) { for (const o of b.parentElement.children) o.setAttribute(o.hasAttribute('aria-pressed') ? 'aria-pressed' : 'aria-checked', String(o === b)); }
</script>`;

describe.skipIf(!executablePath)("inline fix of a yes/no button pair on any site", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it.each(["toggle", "radio"] as const)("presses the named button (%s)", async (kind) => {
    const page: Page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: site(kind) }));
    const report: FillReportEntry[] = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: "https://careers.example.test/apply",
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: file },
      report: (e) => void report.push(e),
      log: () => undefined,
    };
    let handoff: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      handoff = result;
      break;
    }
    const entry = report.filter((e) => e.label.startsWith("Do you have founding")).at(-1)!;
    expect(entry).toMatchObject({ outcome: "NEEDS_YOU" });
    expect(await handoff!.fillField!({ label: entry.label, kind: entry.kind, values: ["No"] } as never)).toBe(true);
    const chosen = await page.$$eval('[aria-pressed="true"], [aria-checked="true"]', (els) => els.map((e) => e.textContent));
    expect(chosen).toEqual(["No"]);
    expect(await page.evaluate(() => sessionStorage.sent)).toBeUndefined();
    await page.close();
  }, 90_000);
});
