/**
 * SEACORP (csod.com): "Degree Type *" in an education panel, a native select listing two bachelor's degrees while the
 * profile says only "Bachelor's Degree". The lists are read again before anything is written.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema, setupFactsSchema } from "@/db/types";
import { degreeQuestion } from "@/domain/degree-choice";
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


const DEGREES = ["Diploma - High School/GED", "Associate of Arts", "Bachelor of Arts", "Master of Arts", "Doctorate", "Bachelor of Science"];
type Variant = "there" | "focus" | "late" | "styled";

const site = (variant: Variant, degrees: readonly string[] = DEGREES) => `<!doctype html><title>Careers</title><meta charset="utf-8"><main><form>
<label for="cv">Resume*</label><input type="file" id="cv" required><br>
<label for="fn">First Name*</label><input id="fn" required><label for="ln">Last Name*</label><input id="ln" required><label for="em">Email*</label><input id="em" type="email" required>
<fieldset><legend>Education</legend>
<label for="education.0.school">School *</label><input id="education.0.school" required>
<label for="education.0.degree">Degree Type *</label>
<div style="position:relative;width:320px;height:32px">${variant === "styled" ? '<div aria-hidden="true" style="border:1px solid #999;height:30px">Select</div>' : ""}
<select id="education.0.degree" required ${variant === "styled" ? 'style="position:absolute;top:0;left:0;width:1px;height:1px;opacity:0"' : ""}><option value="">Select</option></select></div>
</fieldset><button type="submit">Submit application</button></form></main>
<script>
document.addEventListener('submit', (e) => { e.preventDefault(); sessionStorage.sent = 1; });
const select = document.getElementById('education.0.degree');
const add = () => { if (select.options.length > 1) return; ${JSON.stringify(degrees)}.forEach((t, i) => select.add(new Option(t, 'd' + i))); };
select.addEventListener('change', () => sessionStorage.changes = Number(sessionStorage.changes || 0) + 1);
${variant === "focus" ? "select.addEventListener('focus', add);" : variant === "late" ? "setTimeout(add, 500);" : "add();"}
</script>`;

describe.skipIf(!executablePath)("a degree select in an education panel", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function run(html: string, degree = "Bachelor's Degree") {
    const page: Page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
    const report: FillReportEntry[] = [];
    const events: Array<Record<string, unknown>> = [];
    const history = answers.history!;
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: "https://seacorp.csod.example/ux/ats/careersite/1/application",
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: { ...answers, degree, history: { ...history, education: [{ ...history.education[0]!, degree }] } }, resume: file },
      report: (e) => void report.push(e),
      log: (event, data) => void events.push({ event, ...data }),
    };
    let handoff: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      handoff = result;
      break;
    }
    const state = () =>
      page.evaluate(() => {
        const select = document.getElementById("education.0.degree") as HTMLSelectElement;
        return { chosen: select.value === "" ? "" : select.options[select.selectedIndex]!.text, changes: sessionStorage.changes, sent: sessionStorage.sent };
      });
    const entry = report.filter((e) => /^Degree Type/.test(e.label)).at(-1);
    return { page, handoff, entry, state, log: events.map((e) => JSON.stringify(e)).join("\n") };
  }

  for (const variant of ["there", "focus", "late", "styled"] as const) {
    it(`never writes it, says why, and fills the degree the user names (${variant})`, async () => {
      const { page, handoff, entry, state, log } = await run(site(variant));
      expect(entry, log).toMatchObject({ label: "Degree Type * (Education 1)", kind: "select", outcome: "NEEDS_YOU", options: DEGREES });
      expect(degreeQuestion(entry!.label, "Bachelor's Degree", entry!.options)).toBe("Your profile says Bachelor's. Which one is it?");
      expect(await state(), log).toEqual({ chosen: "", changes: undefined, sent: undefined });
      expect(log).not.toContain("DEGRADED");
      expect(handoff?.reason, log).toBe("UNKNOWN_FIELD");
      expect(await handoff!.fillField!({ label: entry!.label, kind: "select", values: ["Bachelor of Science"] } as never), log).toBe(true);
      expect((await state()).chosen).toBe("Bachelor of Science");
      expect((await state()).sent).toBeUndefined();
      await page.close();
    }, 90_000);
  }

  it.each([
    ["BS", DEGREES, "Bachelor of Science"],
    ["Bachelor's Degree", ["Associate of Arts", "Bachelor of Science", "Master of Arts"], "Bachelor of Science"],
  ])("picks the one option that is safe for %s, from a list that loads on focus", async (degree, list, chosen) => {
    const { page, state, log } = await run(site("focus", list), degree);
    expect((await state()).chosen, log).toBe(chosen);
    await page.close();
  }, 90_000);
});
