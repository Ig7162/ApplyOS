/**
 * pnpm dev:import-forms <saved-form-copies.zip>  -> src/worker/automation/real-forms/<ats>/<name>/{form.html,expected.json}
 * Refuses pages with scripts, values, emails or phone numbers. A form already in the library is left alone. New ones are
 * drafts ("reviewed": false): check expected.json against form.html, add wrong answers, then set it to true.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { planImport } from "@/domain/form-copy-import";
import { readZip } from "@/lib/zip";

const LIBRARY = path.resolve(__dirname, "../../src/worker/automation/real-forms");

const file = process.argv[2];
if (!file) {
  console.error("usage: pnpm dev:import-forms <saved-form-copies.zip>");
  process.exit(1);
}
if (statSync(file).size > 100 * 1024 * 1024) throw new Error("that file is too big");
const plan = planImport(readZip(readFileSync(file)));
let added = 0;
for (const form of plan.forms) {
  const dir = path.join(LIBRARY, form.ats, form.name);
  if (existsSync(dir)) continue;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "form.html"), form.html);
  writeFileSync(path.join(dir, "expected.json"), `${JSON.stringify(form.expected, null, 2)}\n`);
  added += 1;
}
for (const r of plan.refused) console.error(`refused ${r.file}: ${r.why}`);
console.log(`added ${added}, already there ${plan.forms.length - added}, refused ${plan.refused.length}`);
process.exit(plan.refused.length > 0 ? 1 : 0);
