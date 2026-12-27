import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import type { AiSession, AskResult } from "../../ai/session";
import { createGenericFiller } from "../generic-filler";
import type { FillerContext, PageLike, StepResult } from "../types";
import { withEyes } from "./with-eyes";

/** The agent loop with Eyes on an imitation page. No network. Skipped without Chrome (set CHROME_PATH). */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const FORM = `<!doctype html><title>Apply</title><main style="font:16px sans-serif;padding:20px"><form id="f">
<p><label for="first">First name *</label><br><input id="first" required style="height:30px;width:300px"></p>
<p><label for="mail">Email *</label><br><input id="mail" type="email" required style="height:30px;width:300px"></p>
<div><p>How did you hear about us? *</p>
<div id="dd" style="cursor:pointer;border:1px solid #999;width:260px;padding:8px"><span id="shown">Select...</span></div>
<div id="list" hidden style="border:1px solid #999;width:260px"><div style="cursor:pointer">Friend</div><div style="cursor:pointer">LinkedIn</div></div></div>
<p><button>Submit application</button></p></form></main>
<script>window.submitted = false; document.getElementById('f').onsubmit = (e) => { e.preventDefault(); window.submitted = true; };
const dd = document.getElementById('dd'), list = document.getElementById('list');
dd.onclick = () => { list.hidden = !list.hidden; };
for (const o of list.children) o.onclick = () => { document.getElementById('shown').textContent = o.textContent; list.hidden = true; };</script></main>`;

describe.skipIf(!executablePath)("the agent loop with eyes", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
  });
  afterAll(async () => browser.close());

  it("answers a dropdown it cannot read by its own rules, flags it, and never submits", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: FORM }));
    let asked = 0;
    const see = async (): Promise<AskResult> => {
      asked += 1;
      const mark = await page.locator("#dd").getAttribute("data-applyos-eye");
      return { ok: true, provider: "gemini", text: JSON.stringify({ action: "open_list", mark: Number(mark), widget: "dropdown" }) };
    };
    const ai = {
      see,
      context: { candidate: { education: [], experience: [] }, company: "Example", role: "Engineer" },
      facts: {},
      ask: async () => ({ ok: false, code: "CAP", provider: null }),
      usage: () => ({ calls: 0, byProvider: {} }),
    } as unknown as AiSession;
    const reports: FillReportEntry[] = [];
    const logs: string[] = [];
    const basics = { fullName: "Ada Lovelace", email: "ada@example.com", phone: "", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] };
    const answers = buildCandidateAnswers({ basics, work: [], education: [], skills: [], projects: [], certifications: [], languages: [] } as never, {} as never);
    const ctx = {
      page: page as unknown as PageLike,
      jobUrl: "https://careers.example.test/apply",
      signal: new AbortController().signal,
      profile: { fullName: basics.fullName, email: basics.email, answers: { ...answers, referralSource: "LinkedIn" }, resume: null },
      ai,
      log: (event: string, data?: unknown) => logs.push(`${event} ${JSON.stringify(data)}`),
      report: (entry: FillReportEntry) => reports.push(entry),
    } as unknown as FillerContext;
    const filler = withEyes(createGenericFiller({ settlePauseMs: 0, formWaitMs: 1000, settleIdleMs: 500 }), { vision: true });
    let last: StepResult | undefined;
    for await (const step of filler.run(ctx)) {
      last = step;
      if (step.kind === "NEEDS_HUMAN") break;
    }
    expect(await page.locator("#shown").textContent(), logs.join("\n")).toBe("LinkedIn");
    expect(await page.inputValue("#first")).toBe("Ada");
    expect(await page.evaluate("window.submitted")).toBe(false);
    expect(asked).toBe(1);
    expect(last).toMatchObject({ reason: "FINAL_REVIEW" });
    expect(reports.find((r) => /hear about us/i.test(r.label))).toMatchObject({ outcome: "FILLED", flag: "check" });
    await page.close();
  }, 30_000);
});
