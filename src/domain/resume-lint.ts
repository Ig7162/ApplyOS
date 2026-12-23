import { z } from "zod";
import { sourceText, type SourceResume } from "./resume-facts";
import { MAX_BULLETS_PER_ENTRY, type TailoredResume } from "./resume-tailor";
import { containsWord, findTerm, isSupported, mentions, normalizeText, TERMS, termsIn } from "./resume-terms";

/** Deterministic checks of a tailored resume against the candidate's own data. Pure. Errors block approval. */

export const MAX_RESUME_WORDS = 650;

export const lintIssueSchema = z.object({
  severity: z.enum(["error", "warning"]),
  code: z.enum(["weak_verb", "missing_tech", "missing_metric", "unsupported_number", "unsupported_tech", "placeholder", "too_long", "too_many_bullets"]),
  message: z.string(),
  /** `<entryId>:<source>` for a bullet, "summary", "skills"; absent = the whole resume. */
  at: z.string().optional(),
});
export type LintIssue = z.infer<typeof lintIssueSchema>;

export const lintReportSchema = z.object({
  issues: z.array(lintIssueSchema),
  wordCount: z.number().int(),
  keywords: z.object({
    used: z.array(z.string()),
    /** The candidate's data supports these, but the tailored text does not use them. */
    unused: z.array(z.string()),
    /** Asked for by the posting, not in the candidate's data: never added. */
    missing: z.array(z.string()),
  }),
});
export type LintReport = z.infer<typeof lintReportSchema>;

export const hasErrors = (report: LintReport): boolean => report.issues.some((i) => i.severity === "error");

const WEAK_RE = /^(worked|working|responsible|helped|helping|assisted|assisting|participated|involved|tasked|duties|was|were|did|handled|used|utili[sz]ed)\b/i;
const WEAK_PHRASE_RE = /\b(worked on|responsible for|helped with|assisted (with|in))\b/i;
const IRREGULAR_VERBS = new Set(["built", "led", "wrote", "cut", "drove", "made", "ran", "set", "rebuilt", "rewrote", "won", "grew", "taught", "brought", "sped", "shrank", "spun", "oversaw", "build", "lead", "write", "design", "develop", "automate", "maintain", "engineer", "architect", "migrate", "reduce", "create", "implement", "ship"]);

const VAGUE_RE = /\b(doubl(?:ed|ing)|tripl(?:ed|ing)|quadrupled|halved|dozens?|hundreds?|thousands?|millions?|billions?|tenfold)\b/gi;
const NUMBER_RE = /(?<![A-Za-z\d.,])(\d+(?:,\d{3})*(?:\.\d+)?)(\s*(?:%|per ?cent\b)|[kKmMbB](?![A-Za-z]))?/g;
const SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 };

const UNITS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TEENS = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const MULTIPLIERS: Record<string, number> = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9 };
const WORD_VALUE = new Map<string, number>([
  ["zero", 0],
  ...[...UNITS, ...TEENS].map((w, i): [string, number] => [w, i + 1]),
  ...TENS.map((w, i): [string, number] => [w, (i + 2) * 10]),
]);
const SPELLED_RE = new RegExp(
  `\\b(${[...WORD_VALUE.keys()].join("|")})\\b(?:[- ](${UNITS.join("|")})\\b)?((?:[- ](?:hundred|thousand|million|billion)\\b)*)(?!\\.[a-z])`,
  "gi",
);

/** "three" -> "3", "twenty-five" -> "25", "two hundred" -> "200". A lone "one" stays a word: it is rarely a metric. */
function spelledToDigits(text: string): string {
  return text.replace(SPELLED_RE, (all: string, first: string, unit: string | undefined, scales: string) => {
    const base = WORD_VALUE.get(first.toLowerCase()) ?? 0;
    const compound = unit !== undefined && base >= 20;
    if (base === 1 && !scales) return all;
    const factor = (scales.match(/[a-z]+/gi) ?? []).reduce((f, w) => f * (MULTIPLIERS[w.toLowerCase()] ?? 1), 1);
    const value = (base + (compound ? (WORD_VALUE.get(unit.toLowerCase()) ?? 0) : 0)) * factor;
    return unit !== undefined && !compound ? `${value} ${unit}` : String(value);
  });
}

/** Comparable numeric claims: "20k" = "20,000" and "three" = "3", while "40%" and "40" differ. Digits inside names (S3, EC2) are skipped. */
export function numbersIn(text: string): string[] {
  const digits = spelledToDigits(normalizeText(text));
  const out: string[] = [];
  for (const m of digits.matchAll(NUMBER_RE)) {
    const suffix = (m[2] ?? "").trim().toLowerCase();
    const value = Number(m[1].replace(/,/g, "")) * (SCALE[suffix] ?? 1);
    out.push(suffix === "%" || suffix.startsWith("per") ? `${value}%` : String(value));
  }
  for (const m of digits.matchAll(VAGUE_RE)) out.push(m[1].toLowerCase());
  return out;
}

/** What the data backs. A "one" in the data ("one service", not "one of") also backs "1". */
function backedNumbers(source: string): Set<string> {
  const out = new Set(numbersIn(source));
  if (/\bone\b(?![- ](?:of|on|another)\b)/i.test(normalizeText(source))) out.add("1");
  return out;
}

const COMMON_CAPS = new Set(["api", "apis", "ui", "ux", "i"]);

/** Names (capitalised or symbol-bearing words after the first) that appear nowhere in the candidate's data. */
function unknownNames(text: string, source: string): string[] {
  const known = TERMS.filter((t) => mentions(text, t));
  return normalizeText(text)
    .split(/[\s,;:()/]+/)
    .slice(1)
    .map((w) => w.replace(/^[^A-Za-z]+|[^A-Za-z0-9+#]+$/g, "").replace(/['’]s$/, ""))
    .filter((w) => /[A-Z]|[a-z][+#]/.test(w) && !COMMON_CAPS.has(w.toLowerCase()))
    .filter((w) => !known.some((t) => [t.name, ...(t.aliases ?? [])].some((n) => containsWord(n, w))))
    .filter((w) => !containsWord(source, w) && !containsWord(source, w.replace(/s$/, "")));
}

/**
 * Claims in `text` that the data does not back. `typed` is what the user added by hand: their own words are their data,
 * so those are warnings; anything the model wrote is an error.
 */
function supportIssues(text: string, modelText: string, numberSource: string, allText: string, at: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const add = (code: "unsupported_number" | "unsupported_tech", claim: string, fromModel: boolean) =>
    issues.push({
      severity: fromModel ? "error" : "warning",
      code,
      at,
      message: fromModel ? `"${claim}" is not in your data` : `You added "${claim}": keep it only if it is true`,
    });
  const allowed = backedNumbers(numberSource);
  const modelNumbers = new Set(numbersIn(modelText));
  for (const n of new Set(numbersIn(text))) if (!allowed.has(n)) add("unsupported_number", n, modelNumbers.has(n));
  const bad = new Set([...termsIn(text).filter((t) => !isSupported(t, allText)).map((t) => t.name), ...unknownNames(text, allText).filter((w) => !findTerm(w))]);
  for (const name of bad) add("unsupported_tech", name, containsWord(modelText, name) || (findTerm(name) !== undefined && termsIn(modelText).some((t) => t.name === name)));
  if (/\[[^\]]{0,20}\]|\bX\s?%|\bXX+\b|\bTBD\b/.test(normalizeText(text))) issues.push({ severity: "error", code: "placeholder", at, message: "Contains a placeholder" });
  return issues;
}

function styleIssues(text: string, hasTech: boolean, at: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const first = (/^[A-Za-z-]+/.exec(text)?.[0] ?? "").toLowerCase();
  const strong = /ed$/.test(first) || IRREGULAR_VERBS.has(first) || IRREGULAR_VERBS.has(first.replace(/s$/, ""));
  if (WEAK_RE.test(text) || WEAK_PHRASE_RE.test(text) || !strong) issues.push({ severity: "warning", code: "weak_verb", at, message: "Start with a strong action verb" });
  if (!hasTech) issues.push({ severity: "warning", code: "missing_tech", at, message: "Name the tech you used" });
  if (numbersIn(text).length === 0) issues.push({ severity: "warning", code: "missing_metric", at, message: "Add a metric (put it in the impact field on your profile)" });
  return issues;
}

/** Everything that will be printed, for word counts and keyword coverage. */
export function resumeText(t: TailoredResume): string {
  return [
    t.summary ?? "",
    ...t.experience.flatMap((e) => [e.title, e.company, e.dates, ...e.bullets.map((b) => b.text)]),
    ...t.projects.flatMap((p) => [p.name, ...p.bullets.map((b) => b.text)]),
    ...t.skills.flatMap((s) => [s.name, ...s.keywords]),
    ...t.education.flatMap((e) => [e.institution, e.degree ?? "", e.field ?? ""]),
  ].join("\n");
}

function keywordCoverage(tailored: TailoredResume, source: SourceResume, posting: string): LintReport["keywords"] {
  const all = sourceText(source);
  const printed = resumeText(tailored);
  const out: LintReport["keywords"] = { used: [], unused: [], missing: [] };
  const seen = new Set<string>();
  for (const term of termsIn(posting)) {
    seen.add(term.name.toLowerCase());
    // Exact terminology counts: the posting's own spelling must be on the page.
    const wording = [term.name, ...(term.aliases ?? [])].filter((w) => containsWord(posting, w, term.caseSensitive === true));
    if (wording.some((w) => containsWord(printed, w))) out.used.push(term.name);
    else if (isSupported(term, all)) out.unused.push(term.name);
    else out.missing.push(term.name);
  }
  // The candidate's own skills that the vocabulary does not know.
  for (const keyword of source.skills.flatMap((s) => s.keywords)) {
    if (seen.has(keyword.toLowerCase()) || findTerm(keyword) || !containsWord(posting, keyword)) continue;
    seen.add(keyword.toLowerCase());
    (containsWord(printed, keyword) ? out.used : out.unused).push(keyword);
  }
  return out;
}

export function lintTailoredResume(tailored: TailoredResume, source: SourceResume, posting: string): LintReport {
  const all = sourceText(source);
  const issues: LintIssue[] = [];
  const entries = [...tailored.experience, ...tailored.projects];
  for (const entry of entries) {
    const src = [...source.experience, ...source.projects].find((e) => e.id === entry.id);
    if (entry.bullets.length > MAX_BULLETS_PER_ENTRY) {
      issues.push({ severity: "warning", code: "too_many_bullets", at: `${entry.id}:0`, message: `More than ${MAX_BULLETS_PER_ENTRY} bullets` });
    }
    for (const b of entry.bullets) {
      const at = `${entry.id}:${b.source}`;
      const from = src?.bullets[b.source];
      // A number must come from the same bullet (or its impact fact), so a metric cannot move between jobs.
      const numberSource = from ? `${from.text}\n${from.impact}` : "";
      const hasTech = termsIn(b.text).length > 0 || (src?.technologies.some((t) => containsWord(b.text, t)) ?? false) || source.skills.some((s) => s.keywords.some((k) => containsWord(b.text, k)));
      issues.push(...supportIssues(b.text, b.modelText, numberSource, all, at), ...styleIssues(b.text, hasTech, at));
    }
  }
  if (tailored.summary) issues.push(...supportIssues(tailored.summary, tailored.summaryModel ?? "", all, all, "summary"));
  for (const keyword of tailored.skills.flatMap((s) => s.keywords)) {
    const term = findTerm(keyword);
    if (term ? !isSupported(term, all) : !normalizeText(all).toLowerCase().includes(normalizeText(keyword).toLowerCase())) {
      issues.push({ severity: "error", code: "unsupported_tech", at: "skills", message: `"${keyword}" is not in your data` });
    }
  }
  const wordCount = resumeText(tailored).split(/\s+/).filter(Boolean).length;
  if (wordCount > MAX_RESUME_WORDS) issues.push({ severity: "warning", code: "too_long", message: `${wordCount} words: aim for one page (550-650)` });
  return { issues, wordCount, keywords: keywordCoverage(tailored, source, posting) };
}
