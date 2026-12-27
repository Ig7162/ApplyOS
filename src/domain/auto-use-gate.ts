/**
 * May a tailored resume be used without the user reading it ("Tailor and use automatically")? Pure, fail closed.
 * Claims the data does not back always block. Style notes the source resume has too do not.
 */
import { sourceText, type SourceEntry, type SourceResume } from "./resume-facts";
import { headingClaims, isListedSkill, openingWeakness, type LintIssue, type LintReport } from "./resume-lint";
import { cleanBullet, MAX_BULLETS_PER_ENTRY, type TailoredBullet, type TailoredResume } from "./resume-tailor";
import { containsWord, findTerm, mentions, termsIn } from "./resume-terms";

/** `claim`: not backed by the data. `length`: more than one page. `style`: the user's own writing guidelines. */
export interface AutoUseBlocker {
  kind: "claim" | "length" | "style";
  /** `<entryId>:<source>` or "skills"; absent = the whole resume. */
  at?: string;
}

const CLAIM_CODES: ReadonlySet<LintIssue["code"]> = new Set(["unsupported_number", "unsupported_tech", "dropped_number", "placeholder"]);

const sourceEntries = (source: SourceResume): SourceEntry[] => [...source.experience, ...source.projects];
const keyed = (content: TailoredResume) =>
  [...content.experience, ...content.projects].flatMap((e) => e.bullets.map((b) => ({ at: `${e.id}:${b.source}`, id: e.id, bullet: b })));

/** A technology or listed skill the source bullet names and the tailored one no longer does. */
function lostTech(from: string, to: string, listed: readonly string[]): boolean {
  return termsIn(from).some((t) => !mentions(to, t)) || listed.some((w) => !findTerm(w) && containsWord(from, w) && !containsWord(to, w));
}

export function autoUseBlockers(lint: LintReport, content: TailoredResume, source: SourceResume): AutoUseBlocker[] {
  const out: AutoUseBlocker[] = [];
  const entries = new Map(sourceEntries(source).map((e) => [e.id, e]));
  const bullets = new Map(keyed(content).map((b) => [b.at, b]));
  const from = (at: string) => {
    const found = bullets.get(at);
    return found ? entries.get(found.id)?.bullets[found.bullet.source] : undefined;
  };
  for (const issue of lint.issues) {
    const at = issue.at === undefined ? {} : { at: issue.at };
    if (issue.confirmed || issue.severity === "error" || CLAIM_CODES.has(issue.code)) out.push({ kind: "claim", ...at });
    else if (issue.code === "filler_wording") out.push({ kind: "style", ...at });
    else if (issue.code === "weak_verb") {
      const key = issue.at ?? "";
      const original = from(key);
      const before = original ? openingWeakness(original.text) : null;
      // The same weakness only: a weak phrase the source did not have is new, even if its verb was unrecognised.
      const inherited = before !== null && (before === "phrase" || openingWeakness(bullets.get(key)!.bullet.text) === "verb");
      if (!inherited) out.push({ kind: "style", ...at });
    } else if (issue.code === "too_many_bullets") {
      const id = (issue.at ?? "").split(":")[0]!;
      const printed = [...content.experience, ...content.projects].find((e) => e.id === id)?.bullets.length ?? 0;
      if ((entries.get(id)?.bullets.length ?? 0) < printed) out.push({ kind: "style" });
    }
    // missing_metric and missing_tech ask for something to be added; too_long is decided by the page count.
  }
  if (lint.pages === undefined || lint.pages > 1) out.push({ kind: "length" });
  const listed = [...source.skills.flatMap((s) => s.keywords), ...sourceEntries(source).flatMap((e) => e.technologies)];
  for (const [at, { bullet }] of bullets) {
    const original = from(at);
    if (original && lostTech(original.text, bullet.text, listed)) out.push({ kind: "style", at });
  }
  return out;
}

/** The short code a run records when the resume is not used. */
export function autoUseCode(blockers: readonly AutoUseBlocker[]): "LINT_FINDING" | "TOO_LONG" | "STYLE" {
  if (blockers.some((b) => b.kind === "claim")) return "LINT_FINDING";
  return blockers.some((b) => b.kind === "length") ? "TOO_LONG" : "STYLE";
}

/** Puts blocked bullets back to their source wording and removes unbacked skills. No model call. */
export function repairForAutoUse(content: TailoredResume, blockers: readonly AutoUseBlocker[], source: SourceResume): TailoredResume {
  const blocked = new Set(blockers.flatMap((b) => (b.at === undefined ? [] : [b.at])));
  const entries = new Map(sourceEntries(source).map((e) => [e.id, e]));
  const restore = <E extends { id: string; bullets: TailoredBullet[] }>(e: E): E => ({
    ...e,
    bullets: e.bullets.map((b) => {
      const original = entries.get(e.id)?.bullets[b.source]?.text;
      // Over 600 characters it cannot be stored as a bullet: it stays blocked.
      if (!blocked.has(`${e.id}:${b.source}`) || original === undefined || original.length > 600 || b.text === original) return b;
      return { text: original, modelText: original, original, source: b.source, restored: true };
    }),
  });
  const skills = blocked.has("skills") ? repairSkills(content.skills, source) : content.skills;
  return { ...content, experience: content.experience.map(restore), projects: content.projects.map(restore), skills };
}

/** Unbacked keywords go; an unbacked heading becomes the candidate's own name for those keywords, else a neutral one. */
function repairSkills(groups: TailoredResume["skills"], source: SourceResume): TailoredResume["skills"] {
  const all = sourceText(source);
  const own = (keywords: string[]) => {
    const wanted = new Set(keywords.map((k) => k.toLowerCase()));
    const scored = source.skills.map((s) => ({ name: s.name, n: s.keywords.filter((k) => wanted.has(k.toLowerCase())).length }));
    return scored.sort((a, b) => b.n - a.n).find((s) => s.n > 0)?.name;
  };
  const taken = new Set(groups.map((s) => s.name.toLowerCase()));
  const neutral = taken.has("skills") ? "Other" : "Skills";
  const out = new Map<string, string[]>();
  for (const s of groups) {
    const keywords = s.keywords.filter((k) => isListedSkill(k, all));
    const backed = headingClaims(s.name, source).length === 0;
    if (keywords.length === 0 && (s.keywords.length > 0 || !backed)) continue;
    const name = backed ? s.name : (own(keywords) ?? neutral);
    out.set(name, [...new Set([...(out.get(name) ?? []), ...keywords])]);
  }
  if (out.size === 0) return source.skills.map((s) => ({ name: s.name, keywords: s.keywords }));
  return [...out].map(([name, keywords]) => ({ name, keywords }));
}

/**
 * Must the user read this resume before ApplyOS may submit a form carrying it? True for an unread one with any finding,
 * any repaired bullet, or one made from a repair or an earlier draft. Their own approval clears `autoApproved`.
 */
export function needsReading(row: { autoApproved: boolean; lint: LintReport; content: TailoredResume }): boolean {
  if (!row.autoApproved) return false;
  return row.lint.issues.length > 0 || row.content.readFirst === true || keyed(row.content).some(({ bullet }) => bullet.restored === true);
}

/** False when the draft holds the same bullets, in the same order, and the same skills as the resume it came from. */
export function differsFromSource(content: TailoredResume, source: SourceResume): boolean {
  const printed = [...content.experience, ...content.projects].map((e) => [e.id, e.bullets.map((b) => cleanBullet(b.text))]);
  const original = sourceEntries(source).map((e) => [e.id, e.bullets.slice(0, MAX_BULLETS_PER_ENTRY).map((b) => cleanBullet(b.text))]);
  const skills = (list: TailoredResume["skills"]) => list.map((s) => [s.name, s.keywords]);
  return JSON.stringify([printed, skills(content.skills)]) !== JSON.stringify([original, skills(source.skills)]);
}

/** No sign of the user's hand in the content. The stored row's timestamps are the authoritative check. */
export function isMachineContent(content: TailoredResume): boolean {
  return !content.confirmations?.length && content.undo === undefined && keyed(content).every(({ bullet }) => bullet.text === bullet.modelText);
}

/**
 * Whether a stored draft still describes the current profile. Employers, titles, dates and education were copied when it
 * was written and the linter does not re-check them; bullets are found by position.
 */
export function draftMatchesSource(content: TailoredResume, source: SourceResume): boolean {
  const education = (list: TailoredResume["education"]) => list.map((e) => [e.institution, e.degree, e.field, e.startDate, e.endDate, e.gpa]);
  const facts = (experience: TailoredResume["experience"] | SourceResume["experience"], projects: TailoredResume["projects"] | SourceResume["projects"]) =>
    JSON.stringify([experience.map((e) => [e.id, e.company, e.title, e.dates]), projects.map((p) => [p.id, p.name, p.technologies ?? []])]);
  if (facts(content.experience, content.projects) !== facts(source.experience, source.projects)) return false;
  if (JSON.stringify(education(content.education)) !== JSON.stringify(education(source.education))) return false;
  const entries = new Map(sourceEntries(source).map((e) => [e.id, e]));
  return keyed(content).every(({ id, bullet }) => entries.get(id)?.bullets[bullet.source]?.text === bullet.original);
}
