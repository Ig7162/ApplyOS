import { z } from "zod";
import { bulletBacking, sourceText, type SourceResume } from "./resume-facts";
import { hasNumber, numbersIn } from "./resume-numbers";
import { droppedNumbers, MAX_BULLETS_PER_ENTRY, type TailoredResume } from "./resume-tailor";
import { containsWord, findTerm, isCompanyName, isSupported, mentions, normalizeText, TERMS, termsIn } from "./resume-terms";

/** Deterministic checks of a tailored resume against the candidate's own data. Pure. Errors block approval. */

export { numbersIn } from "./resume-numbers";

export const MAX_RESUME_WORDS = 650;

export const lintIssueSchema = z.object({
  severity: z.enum(["error", "warning"]),
  code: z.enum(["weak_verb", "missing_tech", "missing_metric", "unsupported_number", "unsupported_tech", "dropped_number", "placeholder", "too_long", "too_many_bullets", "filler_wording"]),
  message: z.string(),
  /** `<entryId>:<source>` for a bullet, "summary", "skills"; absent = the whole resume. */
  at: z.string().optional(),
  /** The user confirmed this finding as their own claim: it is a warning now and no longer blocks approval. */
  confirmed: z.boolean().optional(),
});
export type LintIssue = z.infer<typeof lintIssueSchema>;

export const lintReportSchema = z.object({
  issues: z.array(lintIssueSchema),
  wordCount: z.number().int(),
  /** Pages of the rendered PDF; absent on drafts saved before it was recorded. */
  pages: z.number().int().optional(),
  keywords: z.object({
    used: z.array(z.string()),
    /** The candidate's data supports these, but the tailored text does not use them. */
    unused: z.array(z.string()),
    /** Asked for by the posting, not in the candidate's data: never added. */
    missing: z.array(z.string()),
  }),
});
export type LintReport = z.infer<typeof lintReportSchema>;

/** Errors the user may confirm as their own claim. A placeholder or a dropped number never is. */
export const isBypassable = (issue: LintIssue): boolean => issue.severity === "error" && (issue.code === "unsupported_number" || issue.code === "unsupported_tech");

/** Names one finding. */
export type ClaimRef = { at: string; code: "unsupported_number" | "unsupported_tech"; message: string };

const bulletText = (t: TailoredResume, at: string): string | undefined =>
  [...t.experience, ...t.projects].flatMap((e) => e.bullets.map((b) => [`${e.id}:${b.source}`, b.text] as const)).find(([key]) => key === at)?.[1];

/** A confirmation covers one finding about the exact wording it was made on. */
function applyConfirmations(tailored: TailoredResume, issues: LintIssue[]): LintIssue[] {
  return issues.map((issue) => {
    const covered =
      isBypassable(issue) &&
      tailored.confirmations?.some((c) => c.at === issue.at && c.code === issue.code && c.message === issue.message && c.text === (bulletText(tailored, c.at) ?? ""));
    return covered ? { ...issue, severity: "warning" as const, confirmed: true } : issue;
  });
}

/** Records the named findings as the user's own claims. Only current bypassable errors are taken; anything else is ignored. */
export function confirmClaims(content: TailoredResume, issues: LintIssue[], refs: ClaimRef[], confirmedAt: string): TailoredResume {
  const added = issues.flatMap((i) => {
    if (!isBypassable(i) || !refs.some((r) => r.at === i.at && r.code === i.code && r.message === i.message)) return [];
    const { at = "", message } = i;
    return [{ at, code: i.code as ClaimRef["code"], message, text: bulletText(content, at) ?? "", confirmedAt }];
  });
  if (added.length === 0) return content;
  const kept = (content.confirmations ?? []).filter((c) => !added.some((a) => a.at === c.at && a.code === c.code && a.message === c.message));
  return { ...content, confirmations: [...kept, ...added] };
}

export const hasErrors = (report: LintReport): boolean => report.issues.some((i) => i.severity === "error");

const WEAK_RE = /^(worked|working|responsible|helped|helping|assisted|assisting|participated|involved|tasked|duties|was|were|did|handled|used|utili[sz]ed)\b/i;
const WEAK_PHRASE_RE = /\b(worked on|responsible for|helped with|assisted (with|in))\b/i;
const IRREGULAR_VERBS = new Set(["built", "led", "wrote", "cut", "drove", "made", "ran", "set", "rebuilt", "rewrote", "won", "grew", "taught", "brought", "sped", "shrank", "spun", "oversaw", "build", "lead", "write", "design", "develop", "automate", "maintain", "engineer", "architect", "migrate", "reduce", "create", "implement", "ship"]);

/** What the data backs. A "one" in the data ("one service", not "one of") also backs "1". */
export function backedNumbers(source: string): Set<string> {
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
function supportIssues(text: string, modelText: string, numberSource: string, allText: string, at: string, bullet?: BulletScope): LintIssue[] {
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
  const fromModel = (name: string) => containsWord(modelText, name) || (findTerm(name) !== undefined && termsIn(modelText).some((t) => t.name === name));
  for (const name of bad) add("unsupported_tech", name, fromModel(name));
  // Known to the candidate, but not shown for THIS bullet: its job's list or the skills list never counts.
  if (bullet) {
    const elsewhere = [
      ...termsIn(text).filter((t) => !isSupported(t, bullet.backing)).map((t) => t.name),
      ...bullet.listed.filter((w) => !findTerm(w) && containsWord(text, w) && !containsWord(bullet.backing, w)),
    ].filter((name) => !bad.has(name));
    // "GitHub Actions" is reported once, not also as "GitHub".
    for (const name of new Set(elsewhere)) {
      if (elsewhere.some((other) => other !== name && containsWord(other, name))) continue;
      const wrote = fromModel(name);
      issues.push({
        severity: wrote ? "error" : "warning",
        code: "unsupported_tech",
        at,
        message: wrote
          ? `"${name}" is not shown for this bullet (not in its text, impact or project technologies)`
          : `You added "${name}": keep it only if this work used it`,
      });
    }
  }
  if (/\[[^\]]{0,20}\]|\bX\s?%|\bXX+\b|\bTBD\b/.test(normalizeText(text))) issues.push({ severity: "error", code: "placeholder", at, message: "Contains a placeholder" });
  return issues;
}

interface BulletScope {
  /** The only text that may back a technology named in this bullet. */
  backing: string;
  /** Technologies and skills the candidate lists anywhere, for names the vocabulary does not know. */
  listed: string[];
}

export const hasFillerWording = (text: string): boolean => /\baccomplishing\b|\baccomplished\b.*\bas measured by\b/i.test(text);

/** Why a bullet's opening counts as weak: a known weak phrase, or just no recognised action verb. Null = strong. */
export function openingWeakness(text: string): "phrase" | "verb" | null {
  if (WEAK_RE.test(text) || WEAK_PHRASE_RE.test(text)) return "phrase";
  const first = (/^[A-Za-z-]+/.exec(text)?.[0] ?? "").toLowerCase();
  const strong = /ed$/.test(first) || IRREGULAR_VERBS.has(first) || IRREGULAR_VERBS.has(first.replace(/s$/, ""));
  return strong ? null : "verb";
}

function styleIssues(text: string, hasTech: boolean, hasMetric: boolean, at: string): LintIssue[] {
  const issues: LintIssue[] = [];
  if (openingWeakness(text)) issues.push({ severity: "warning", code: "weak_verb", at, message: "Start with a strong action verb" });
  if (hasFillerWording(text)) issues.push({ severity: "warning", code: "filler_wording", at, message: 'Reword: "accomplishing" is filler; say what you did and the result' });
  if (!hasTech) issues.push({ severity: "warning", code: "missing_tech", at, message: "Name the tech you used" });
  if (!hasMetric) issues.push({ severity: "warning", code: "missing_metric", at, message: "Add a metric (under Facts for tailored resumes on your profile)" });
  return issues;
}

/** Notes on a bullet the user wrote themselves: their words are their data, so claims and style are only warnings. */
export function userBulletIssues(text: string, evidence: string): LintIssue[] {
  return [...supportIssues(text, "", evidence, evidence, "summary"), ...styleIssues(text, termsIn(text).length > 0, numbersIn(text).length > 0, "summary")];
}

/** Claims in free text (the portfolio's "about") that the candidate's data does not back. */
export function claimIssues(text: string, source: SourceResume): LintIssue[] {
  const all = sourceText(source);
  return supportIssues(text, text, all, all, "summary");
}

/** Everything that will be printed (the template has no summary), for word counts and keyword coverage. */
export function resumeText(t: TailoredResume): string {
  return [
    ...t.experience.flatMap((e) => [e.title, e.company, e.dates, ...e.bullets.map((b) => b.text)]),
    ...t.projects.flatMap((p) => [p.name, ...p.bullets.map((b) => b.text)]),
    ...t.skills.flatMap((s) => [s.name, ...s.keywords]),
    ...t.education.flatMap((e) => [e.institution, e.degree ?? "", e.field ?? ""]),
  ].join("\n");
}

function keywordCoverage(tailored: TailoredResume, source: SourceResume, posting: string, company: string): LintReport["keywords"] {
  const all = sourceText(source);
  const printed = resumeText(tailored);
  const out: LintReport["keywords"] = { used: [], unused: [], missing: [] };
  const seen = new Set<string>();
  for (const term of termsIn(posting)) {
    seen.add(term.name.toLowerCase());
    if (isCompanyName(term.name, company)) continue;
    // Exact terminology counts: the posting's own spelling must be on the page.
    const wording = [term.name, ...(term.aliases ?? [])].filter((w) => containsWord(posting, w, term.caseSensitive === true));
    if (wording.some((w) => containsWord(printed, w))) out.used.push(term.name);
    else if (isSupported(term, all)) out.unused.push(term.name);
    else out.missing.push(term.name);
  }
  // The candidate's own skills that the vocabulary does not know.
  for (const keyword of source.skills.flatMap((s) => s.keywords)) {
    if (seen.has(keyword.toLowerCase()) || findTerm(keyword) || isCompanyName(keyword, company) || !containsWord(posting, keyword)) continue;
    seen.add(keyword.toLowerCase());
    (containsWord(printed, keyword) ? out.used : out.unused).push(keyword);
  }
  return out;
}

/** Whether a skills-list keyword is backed by the candidate's data (`all` = sourceText). */
export function isListedSkill(keyword: string, all: string): boolean {
  const term = findTerm(keyword);
  return term ? isSupported(term, all) : normalizeText(all).toLowerCase().includes(normalizeText(keyword).toLowerCase());
}

/** Words a skills heading may use that claim no particular technology. */
const HEADING_WORDS = new Set(
  ("a additional analysis and api apis applications architecture areas automation backend build certifications cloud collaboration competencies computer concepts core cs " +
    "data database databases design developer development devops engineering environments focus framework frameworks front frontend full infrastructure interests " +
    "languages libraries library management markup methodologies mobile of operating other platforms practices processes professional programming query science " +
    "scripting security server services skill skills soft software stack systems technical technologies testing tool tooling tools utilities web end back").split(" "),
);

/**
 * What a skills-group heading claims that the data does not back: vocabulary technologies it does not support, then any
 * other word that is neither ordinary heading wording nor anywhere in the data. The candidate's own group names pass.
 */
export function headingClaims(name: string, source: SourceResume): string[] {
  const clean = normalizeText(name).trim();
  if (source.skills.some((s) => normalizeText(s.name).trim().toLowerCase() === clean.toLowerCase())) return [];
  const all = sourceText(source);
  const words = (v: string) => v.split(/[\s,;:()/&|]+|-/).map((w) => w.replace(/^[^A-Za-z0-9.]+|[^A-Za-z0-9+#]+$/g, "")).filter(Boolean);
  const ordinary = (w: string) => HEADING_WORDS.has(w.toLowerCase());
  const terms = termsIn(clean);
  const bad = terms.filter((t) => !isSupported(t, all) && !words(t.name).every(ordinary)).map((t) => t.name);
  const inTerm = new Set(terms.flatMap((t) => [t.name, ...(t.aliases ?? [])]).flatMap((n) => words(n.toLowerCase())));
  const unknown = words(clean).filter((w) => !ordinary(w) && !inTerm.has(w.toLowerCase()) && !containsWord(all, w));
  return [...new Set([...bad, ...unknown])];
}

export function lintTailoredResume(tailored: TailoredResume, source: SourceResume, posting: string, company = ""): LintReport {
  const all = sourceText(source);
  const issues: LintIssue[] = [];
  const entries = [...tailored.experience, ...tailored.projects];
  const listed = [...new Set([...source.skills.flatMap((s) => s.keywords), ...[...source.experience, ...source.projects].flatMap((e) => e.technologies)])];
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
      // A job or project that lists its technologies already shows the tech: only warn when there is none to see.
      const hasTech = termsIn(b.text).length > 0 || (src?.technologies.length ?? 0) > 0 || source.skills.some((s) => s.keywords.some((k) => containsWord(b.text, k)));
      const scope = { backing: src ? bulletBacking(src, b.source) : "", listed };
      const lost = from && b.text === b.modelText ? droppedNumbers(from.text, b.text) : [];
      if (lost.length > 0) issues.push({ severity: "error", code: "dropped_number", at, message: `The rewrite dropped ${lost.join(", ")}` });
      issues.push(...supportIssues(b.text, b.modelText, numberSource, all, at, scope), ...styleIssues(b.text, hasTech, hasNumber(b.text) || (from !== undefined && hasNumber(from.text)), at));
    }
  }
  for (const keyword of tailored.skills.flatMap((s) => s.keywords)) {
    if (!isListedSkill(keyword, all)) {
      issues.push({ severity: "error", code: "unsupported_tech", at: "skills", message: `"${keyword}" is not in your data` });
    }
  }
  // Headings are the model's words and are printed too.
  for (const claim of new Set(tailored.skills.flatMap((s) => headingClaims(s.name, source)))) {
    issues.push({ severity: "error", code: "unsupported_tech", at: "skills", message: `"${claim}" (a skills heading) is not in your data` });
  }
  const wordCount = resumeText(tailored).split(/\s+/).filter(Boolean).length;
  if (wordCount > MAX_RESUME_WORDS) issues.push({ severity: "warning", code: "too_long", message: `${wordCount} words: aim for one page (550-650)` });
  return { issues: applyConfirmations(tailored, issues), wordCount, keywords: keywordCoverage(tailored, source, posting, company) };
}
