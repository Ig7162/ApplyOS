/**
 * pnpm dev:seed-forms  -> rebuilds the "imitation-*" forms in the real-forms library from hand-written pages in this repo,
 * through the same reader and sanitizer as a real copy. They are NOT copies of any real site. Needs Chrome (CHROME_PATH).
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { atsOfHost, formCopyFields } from "@/domain/form-copy";
import { draftExpected } from "@/domain/form-copy-import";
import { pinpoint, PINPOINT_APPLY } from "@/worker/automation/generic/live2-fixtures";
import { PAYLOCITY_APPLY, paylocityApply } from "@/worker/automation/generic/realsites-fixtures";
import { SR_FORM, srForm } from "@/worker/automation/generic/shadow-fixtures";
import type { PageLike } from "@/worker/automation/types";
import { copyFormPage } from "@/worker/xray/form-copy";
import { lookAtForm } from "@/worker/xray/look";

const LIBRARY = path.resolve(__dirname, "../../src/worker/automation/real-forms");

const q = (label: string, control: string) => `<li class="application-question"><div class="application-label">${label}</div><div class="application-field">${control}</div></li>`;
const star = ' <span class="required">\u2731</span>';
const LEVER = `<!doctype html><meta charset="utf-8"><title>Apply</title><form><ul>
${q("Resume/CV" + star, '<input type="file" name="resume" required>')}
${q("Full name" + star, '<input type="text" name="name" required>')}
${q("Email" + star, '<input type="email" name="email" required>')}
${q("Phone", '<input type="tel" name="phone">')}
${q("LinkedIn URL", '<input type="url" name="urls[LinkedIn]">')}
${q("Disability status", '<select name="eeo[disability]"><option value="">Select ...</option><option>Yes, I have a disability, or have had one in the past</option><option>No, I do not have a disability and have not had one in the past</option><option>I do not want to answer</option></select>')}
</ul><button type="submit">Submit application</button></form>`;

/** Drawn checkboxes and radios: the real input is invisible under its own label. */
const COVERED = `<!doctype html><meta charset="utf-8"><title>Apply</title><style>
.box{position:relative;display:block;height:28px}.box input{position:absolute;left:0;top:4px;opacity:0;width:18px;height:18px;margin:0}
.box label{position:absolute;left:0;top:0;width:260px;height:28px;padding-left:26px}</style><main><h1>Apply</h1><form onsubmit="return false">
<label for="first">First name *</label><input id="first" required>
<label for="shift">Which shift can you cover? *</label><select id="shift" required><option value="">Select...</option><option>Days</option><option>Nights</option></select>
<fieldset><legend>Are you legally authorized to work in the United States? *</legend>
<div class="box"><input type="radio" id="y" name="auth" required><label for="y">Yes</label></div>
<div class="box"><input type="radio" id="n" name="auth"><label for="n">No</label></div></fieldset>
<label for="resume">Resume *</label><input type="file" id="resume" required>
<button type="submit">Submit application</button></form></main>`;

/** `reviewed`: expected.json was checked by hand against the page. */
const SEEDS = [
  { name: "lever-standard", url: "https://jobs.lever.co/example/1", html: LEVER, reviewed: true },
  { name: "covered-choices", url: "https://careers.example.test/apply", html: COVERED, reviewed: true },
  { name: "react-selects", url: PINPOINT_APPLY, html: pinpoint, reviewed: true },
  { name: "paged-form", url: PAYLOCITY_APPLY, html: paylocityApply, reviewed: true },
  { name: "web-components", url: SR_FORM, html: srForm, reviewed: true },
];

async function main() {
  const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
  if (!executablePath) throw new Error("no Chrome found: set CHROME_PATH");
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  try {
    for (const seed of SEEDS) {
      const page = await browser.newPage();
      await page.route("**/*", (r) => (r.request().isNavigationRequest() ? r.fulfill({ contentType: "text/html; charset=utf-8", body: seed.html }) : r.abort()));
      const look = await lookAtForm(page as unknown as PageLike, seed.url, { signal: new AbortController().signal, pollMs: 100, formWaitMs: 1500, settleMs: 100 });
      const copy = await copyFormPage(page as unknown as PageLike, { identity: [], place: [] });
      await page.close();
      if (!copy || look.questions.length === 0) throw new Error(`${seed.name}: nothing to save (${look.code ?? "not copied"})`);
      const ats = atsOfHost(new URL(seed.url).hostname);
      const dir = path.join(LIBRARY, ats, `imitation-${seed.name}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "form.html"), copy.html);
      const expected = { ...draftExpected(ats, "imitation", formCopyFields(look.questions), "imitation"), reviewed: seed.reviewed };
      writeFileSync(path.join(dir, "expected.json"), `${JSON.stringify(expected, null, 2)}\n`);
      console.log(`${ats}/imitation-${seed.name}: ${look.questions.length} fields, ${copy.html.length} bytes, ${look.coverage}`);
    }
  } finally {
    await browser.close();
  }
}
main();
