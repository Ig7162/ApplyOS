import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { EeoAnswers } from "@/domain/eeo-mapping";
import type { FillReportEntry } from "@/domain/fill-report";
import { createLeverFiller } from "./lever-filler";
import type { FillerContext, PageLike, StepResult } from "./types";

/** Lever's disability self-identification signature block, on a real Chrome DOM. No network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [], education: [],
});
const q = (label: string, control: string) => `<li class="application-question"><div class="application-label">${label}</div><div class="application-field">${control}</div></li>`;
const star = ' <span class="required">\u2731</span>';
const html = (required: string) => `<!doctype html><meta charset="utf-8"><title>Apply</title><form onsubmit="window.sent = 1; return false"><ul>
${q("Full name" + star, '<input type="text" name="name" required>')}
${q("Email" + star, '<input type="email" name="email" required>')}
${q("Disability status", '<select name="eeo[disability]"><option value="">Select ...</option><option>Yes, I have a disability, or have had one in the past</option><option>No, I do not have a disability and have not had one in the past</option><option>I do not want to answer</option></select>')}
${q("Name" + star, `<input type="text" name="eeo[disabilitySignature]" ${required}>`)}
${q("Date" + star, `<input type="text" name="eeo[disabilitySignatureDate]" placeholder="MM/DD/YYYY" ${required}>`)}
</ul><input type="file" name="resume"><button type="submit">Submit application</button></form>`;

describe.skipIf(!executablePath)("Lever disability signature block", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function run(required: string, eeo?: EeoAnswers, sign = false) {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html(required) }));
    const report: FillReportEntry[] = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: "https://jobs.lever.co/acme/1",
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: { ...buildCandidateAnswers(resume, {}), ...(sign ? { autoESign: true, eSignatureName: "Zelda Quimby" } : {}) }, resume: null },
      report: (e) => void report.push(e),
      ...(eeo ? { eeo } : {}),
    };
    let handoff: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    for await (const result of createLeverFiller({ settlePauseMs: 0, settleLoadMs: 500, settleIdleMs: 500, parsePauseMs: 0, pollMs: 50, formWaitMs: 1000 }).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      handoff = result;
      break;
    }
    const signed = [await page.inputValue('[name="eeo[disabilitySignature]"]'), await page.inputValue('[name="eeo[disabilitySignatureDate]"]')];
    await page.close();
    const block = report.filter((e) => /^(Name|Date)\b/.test(e.label)).map((e) => [e.label.replace(/[^A-Za-z]/g, ""), e.required]);
    return { handoff, block, signed, report };
  }

  it("is not needed while the disability question is blank or declined", async () => {
    for (const eeo of [undefined, { gender: "DECLINE", hispanicLatino: "DECLINE", raceEthnicity: "DECLINE", veteranStatus: "DECLINE", disabilityStatus: "DECLINE" } as EeoAnswers]) {
      const { handoff, block, signed } = await run("", eeo);
      expect(block).toEqual([["Name", false], ["Date", false]]);
      expect(signed).toEqual(["", ""]);
      expect(handoff?.reason).toBe("FINAL_REVIEW");
    }
  }, 60_000);

  it("stays the user's once the disability question is answered, or where the boxes themselves demand it", async () => {
    const answered = await run("", { gender: "DECLINE", hispanicLatino: "DECLINE", raceEthnicity: "DECLINE", veteranStatus: "DECLINE", disabilityStatus: "No, I do not have a disability" });
    const demanded = await run("required");
    for (const { handoff, block, signed } of [answered, demanded]) {
      expect(block).toEqual([["Name", true], ["Date", true]]);
      expect(signed).toEqual(["", ""]);
      expect(handoff?.reason).toBe("UNKNOWN_FIELD");
    }
  }, 60_000);

  it("is signed under the permission once the saved answer, a decline included, was chosen", async () => {
    const base = { gender: "DECLINE", hispanicLatino: "DECLINE", raceEthnicity: "DECLINE", veteranStatus: "DECLINE" } as const;
    for (const disabilityStatus of ["No, I do not have a disability", "DECLINE"]) {
      const { handoff, signed, report } = await run("", { ...base, disabilityStatus } as EeoAnswers, true);
      expect(signed).toEqual(["Zelda Quimby", expect.stringMatching(/^\d{2}\/\d{2}\/\d{4}$/)]);
      expect(handoff?.reason).toBe("FINAL_REVIEW");
      expect(report.filter((e) => e.signed).map((e) => e.outcome)).toEqual(["AUTO_ACK", "AUTO_ACK"]);
    }
    // No consent, so the question stays blank and nothing is signed.
    expect((await run("", undefined, true)).signed).toEqual(["", ""]);
  }, 60_000);
});
