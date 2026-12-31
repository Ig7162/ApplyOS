import type { ResumeData } from "@/db/types";
import { buildSourceResume, EMPTY_RESUME_FACTS, sourceText, type ResumeFacts } from "./resume-facts";
import { claimsUnfinishedDegree, degreeLevel, unsupportedCircumstance, type Studies } from "./draft-circumstances";
import { monthsWorked } from "./experience-answers";
import { backedNumbers } from "./resume-lint";
import { numbersIn } from "./resume-numbers";
import { containsWord, isSupported, normalizeText, termsIn } from "./resume-terms";

/**
 * The tailored resume's honesty checks for AI-drafted form answers. Pure. A draft may only name technologies and numbers
 * the candidate's own data holds; the job posting never counts.
 */

export type DraftClaim = "UNSUPPORTED_TECH" | "UNSUPPORTED_NUMBER" | "UNSUPPORTED_ATTRIBUTION" | "UNSUPPORTED_CIRCUMSTANCE" | "UNFINISHED_DEGREE" | "UNSUPPORTED_ANSWER";

export interface DraftEvidence {
  /** Everything the candidate has said about themselves. */
  all: string;
  /** What each job's own words show: the only backing for a technology tied to that job. */
  roles: Array<{ company: string; title: string; backing: string }>;
  /** What each project's own bullets and technology list show: the only backing for a technology tied to that project. */
  projects: Array<{ name: string; backing: string }>;
  /** Their own words only (no saved form answers): what may back how they say they worked. */
  own: string;
  studies: Studies[];
  /** Months in dated jobs, overlaps once; null = none is dated. */
  months?: number | null;
}

export function draftEvidence(resume: ResumeData, facts: ResumeFacts = EMPTY_RESUME_FACTS, extra: readonly string[] = [], now: Date = new Date()): DraftEvidence {
  const source = buildSourceResume(resume, facts);
  // Years only: the month digits of "2026-06" are not a number the candidate claims.
  const years = [...resume.work, ...resume.education, ...resume.projects]
    .flatMap((e) => ["startDate" in e ? e.startDate : undefined, "endDate" in e ? e.endDate : undefined])
    .flatMap((d) => (d ? [d.slice(0, 4)] : []));
  const own = [sourceText(source), ...resume.projects.map((p) => p.description ?? "")].join("\n");
  const month = now.toISOString().slice(0, 7);
  return {
    own,
    months: monthsWorked(resume.work, now),
    // A school with no end date, or one whose end month has not passed, is not finished.
    studies: resume.education.map((e) => ({ level: degreeLevel(e.degree ?? ""), done: Boolean(e.endDate) && e.endDate!.slice(0, 7) < month })),
    all: [own, ...years, ...extra].join("\n"),
    roles: source.experience.map((e) => ({ company: e.company, title: e.title, backing: e.bullets.flatMap((b) => [b.text, b.impact]).join("\n") })),
    projects: source.projects.map((p) => ({
      name: p.name,
      backing: [
        ...p.technologies,
        ...p.bullets.flatMap((b) => [b.text, b.impact]),
        ...resume.projects.filter((r) => r.name.toLowerCase() === p.name.toLowerCase()).flatMap((r) => [r.description ?? "", ...r.highlights]),
      ].join("\n"),
    })),
  };
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "Spring 2027" is a term of the year, not the framework. */
const SEASON_RE = /\bSpring(?=\s+(?:19|20)\d\d\b)/g;
const LINK_RE = /(?:\bhttps?:\/\/|\bwww\.)\S+|\b[\w-]+\.(?:com|io|dev|org|net)\/\S*/gi;
const INTERN_RE = /\bintern(?:ship)?s?\b/i;

const GENERIC_TAIL_RE = /(\s+(system|app|application|platform|project|tool|website|web|management|dashboard|service|portal))+$/i;
/** A sentence that goes on about the project named before it. */
const SAME_PROJECT_RE = /^(it|its|the (project|app|application|system|platform|tool|site)|this project|that project)\b/i;

/** The ways a project is named in prose: "Smart Warehouse Inventory System" is also "the Smart Warehouse project". */
function projectNames(name: string): string[] {
  const head = (name.split(/\s*(?:[|(:–—]|\s-\s)\s*/)[0] ?? "").trim();
  const core = head.replace(GENERIC_TAIL_RE, "");
  const words = core.split(/\s+/);
  const short = [core, ...(words.length >= 3 ? [words.slice(0, 2).join(" ")] : [])].filter((n) => n.length >= 5 && !(termsIn(n).length > 0 && !n.includes(" ")));
  return [...new Set([name.trim(), head, ...short])].filter(Boolean);
}
const nameRe = (name: string): RegExp => new RegExp(`(?<![A-Za-z0-9])${escapeRe(name)}(?![A-Za-z0-9])`, "gi");

/** The first claim in `text` that the evidence does not back; null when there is none. */
export function unsupportedClaim(text: string, evidence: DraftEvidence, job: { company: string; title: string }): DraftClaim | null {
  // The employer and role being applied to are named, not claimed.
  // Links are checked against the candidate's own elsewhere; "github.com/x" is not a claim about GitHub.
  const plain = normalizeText(text).replace(SEASON_RE, "spring").replace(LINK_RE, " ");
  let claims = plain;
  for (const name of [job.title, job.company]) {
    if (name.trim()) claims = claims.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRe(normalizeText(name.trim()))}(?![A-Za-z0-9])`, "gi"), " ");
  }
  if (termsIn(claims).some((t) => !isSupported(t, evidence.all))) return "UNSUPPORTED_TECH";
  const allowed = backedNumbers(evidence.all);
  if (numbersIn(claims).some((n) => !allowed.has(n))) return "UNSUPPORTED_NUMBER";
  // A sentence that names a job (or "my internship") or a project may only tie to it what its own bullets show.
  const projects = evidence.projects.map((p) => ({ names: projectNames(normalizeText(p.name)), backing: p.backing }));
  let carried: typeof projects = [];
  for (const sentence of plain.split(/(?<=[.!?])\s+|\n+/)) {
    const roles = evidence.roles.filter((r) => containsWord(sentence, r.company) || (INTERN_RE.test(sentence) && INTERN_RE.test(r.title)));
    let spoken = projects.filter((p) => p.names.some((n) => nameRe(n).test(sentence)));
    if (spoken.length === 0 && roles.length === 0 && SAME_PROJECT_RE.test(sentence.trim())) spoken = carried;
    carried = spoken;
    if (roles.length === 0 && spoken.length === 0) continue;
    let rest = sentence;
    for (const r of roles) for (const name of [r.title, r.company]) rest = rest.split(name).join(" ");
    for (const p of spoken) for (const name of p.names) rest = rest.replace(nameRe(name), " ");
    const backing = [...roles, ...spoken].map((x) => x.backing).join("\n");
    if (termsIn(rest).some((t) => !isSupported(t, backing))) return "UNSUPPORTED_ATTRIBUTION";
  }
  if (claimsUnfinishedDegree(plain, evidence.studies)) return "UNFINISHED_DEGREE";
  return unsupportedCircumstance(claims, evidence.own) ? "UNSUPPORTED_CIRCUMSTANCE" : null;
}
