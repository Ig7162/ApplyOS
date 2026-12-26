import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema, setupFactsSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { EeoAnswers } from "@/domain/eeo-mapping";
import type { FillReportEntry } from "@/domain/fill-report";
import { createAshbyFiller } from "./ashby-filler";
import { createGenericFiller } from "./generic-filler";
import { createGreenhouseFiller } from "./greenhouse-filler";
import type { FillerContext, FormFiller, PageLike } from "./types";

/** The CC-305 name and date boxes on imitation forms, on a real Chrome DOM. No network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [], education: [],
});
const eeo: EeoAnswers = { gender: "DECLINE", hispanicLatino: "DECLINE", raceEthnicity: "DECLINE", veteranStatus: "DECLINE", disabilityStatus: "No, I do not have a disability" };
const options = ["Yes, I have a disability, or have had one in the past", "No, I do not have a disability and have not had one in the past", "I do not want to answer"];
const select = (id: string) => `<select id="${id}" name="${id}"><option value="">Select...</option>${options.map((o) => `<option>${o}</option>`).join("")}</select>`;
const intro = "<h3>Voluntary Self-Identification of Disability</h3><p>Form CC-305</p>";

const greenhouse = `<form id="application-form"><label for="first_name">First Name*</label><input id="first_name" type="text" required><label for="email">Email*</label><input id="email" type="email" required>
<div id="demographic-section">${intro}<label for="dis">Disability Status</label>${select("dis")}
<label for="signame">Name</label><input id="signame" type="text"><label for="sigdate">Date</label><input id="sigdate" type="text" placeholder="MM/DD/YYYY"></div><button type="submit">Submit application</button></form>`;

const entry = (label: string, control: string) => `<div class="ashby-application-form-fieldEntry"><label class="ashby-application-form-question-title">${label}</label>${control}</div>`;
const ashby = `<form>${entry("Email", '<input type="email" id="email">')}<div class="survey">${intro}
${entry("Disability Status", options.map((o, i) => `<label><input type="radio" name="dis" id="dis${i}">${o}</label>`).join(""))}
${entry("Name", '<input type="text" id="signame">')}${entry("Date", '<input type="text" id="sigdate">')}</div><button type="submit">Submit Application</button></form>`;

const generic = `<form><label for="em">Email*</label><input id="em" type="email" required><fieldset>${intro}<label for="dis">Disability Status</label>${select("dis")}
<label for="signame">Name</label><input id="signame" type="text"><label for="sigdate">Date</label><input id="sigdate" type="text" placeholder="MM/DD/YYYY"></fieldset><button type="submit">Submit application</button></form>`;

const fast = { settlePauseMs: 0, settleLoadMs: 500, settleIdleMs: 500, parsePauseMs: 0, pollMs: 50, formWaitMs: 1000, lateFrameWaitMs: 100, optionWaitMs: 600, fieldTimeoutMs: 3000 };
const sites: [string, () => FormFiller, string, string][] = [
  ["Greenhouse", () => createGreenhouseFiller(fast), "https://job-boards.greenhouse.io/acme/jobs/1", greenhouse],
  ["Ashby", () => createAshbyFiller(fast), "https://jobs.ashbyhq.com/acme/11111111-1111-1111-1111-111111111111", ashby],
  ["the agent loop", () => createGenericFiller(fast), "https://careers.example.test/apply/1", generic],
];

describe.skipIf(!executablePath)("the disability form's name and date", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function run(filler: FormFiller, url: string, html: string, more: { sign: boolean; eeo?: EeoAnswers }) {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><meta charset="utf-8"><title>Apply</title>${html}` }));
    await page.goto(url);
    const report: FillReportEntry[] = [];
    const answers = { ...buildCandidateAnswers(resume, {}), setup: setupFactsSchema.parse({}), autoESign: more.sign || undefined, eSignatureName: "Zelda Q. Quimby" };
    const ctx: FillerContext = {
      page: page satisfies PageLike, jobUrl: url, signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: null },
      report: (e) => void report.push(e),
      ...(more.eeo ? { eeo: more.eeo } : {}),
    };
    for await (const result of filler.run(ctx)) if (result.kind === "NEEDS_HUMAN") break;
    const boxes = [await page.inputValue("#signame"), await page.inputValue("#sigdate")];
    await page.close();
    return { boxes, report };
  }

  for (const [name, make, url, html] of sites) {
    it(`${name}: signs only beside a disability answer it filled, with the permission on`, async () => {
      const on = await run(make(), url, html, { sign: true, eeo });
      expect(on.boxes, JSON.stringify(on.report)).toEqual(["Zelda Q. Quimby", expect.stringMatching(/^\d{2}\/\d{2}\/\d{4}$/)]);
      expect(on.report.filter((e) => e.signed).map((e) => e.label)).toEqual(["Name", "Date"]);
      expect(on.report.filter((e) => /disab/i.test(e.label)).every((e) => e.value === undefined)).toBe(true);
      for (const more of [{ sign: false, eeo }, { sign: true }]) {
        const off = await run(make(), url, html, more);
        expect(off.boxes, JSON.stringify(off.report)).toEqual(["", ""]);
      }
    }, 90_000);
  }
});
