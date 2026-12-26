import type { ResumeData } from "@/db/types";
import { buildSourceResume, EMPTY_RESUME_FACTS, sourceText, type ResumeFacts } from "./resume-facts";
import { backedNumbers } from "./resume-lint";
import { numbersIn } from "./resume-numbers";
import { containsWord, isSupported, normalizeText, termsIn } from "./resume-terms";

/**
 * The tailored resume's honesty checks for AI-drafted form answers. Pure. A draft may only name technologies and numbers
 * the candidate's own data holds; the job posting never counts.
 */

export type DraftClaim = "UNSUPPORTED_TECH" | "UNSUPPORTED_NUMBER" | "UNSUPPORTED_ATTRIBUTION";

export interface DraftEvidence {
  /** Everything the candidate has said about themselves. */
  all: string;
  /** What each job's own words show: the only backing for a technology tied to that job. */
  roles: Array<{ company: string; title: string; backing: string }>;
}

export function draftEvidence(resume: ResumeData, facts: ResumeFacts = EMPTY_RESUME_FACTS, extra: readonly string[] = []): DraftEvidence {
  const source = buildSourceResume(resume, facts);
  // Years only: the month digits of "2026-06" are not a number the candidate claims.
  const years = [...resume.work, ...resume.education, ...resume.projects]
    .flatMap((e) => ["startDate" in e ? e.startDate : undefined, "endDate" in e ? e.endDate : undefined])
    .flatMap((d) => (d ? [d.slice(0, 4)] : []));
  return {
    all: [sourceText(source), ...resume.projects.map((p) => p.description ?? ""), ...years, ...extra].join("\n"),
    roles: source.experience.map((e) => ({ company: e.company, title: e.title, backing: e.bullets.flatMap((b) => [b.text, b.impact]).join("\n") })),
  };
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "Spring 2027" is a term of the year, not the framework. */
const SEASON_RE = /\bSpring(?=\s+(?:19|20)\d\d\b)/g;
const LINK_RE = /(?:\bhttps?:\/\/|\bwww\.)\S+|\b[\w-]+\.(?:com|io|dev|org|net)\/\S*/gi;
const INTERN_RE = /\bintern(?:ship)?s?\b/i;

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
  // A sentence that names a job (or "my internship") may only tie to it what that job's bullets show.
  for (const sentence of plain.split(/(?<=[.!?])\s+|\n+/)) {
    const named = evidence.roles.filter((r) => containsWord(sentence, r.company) || (INTERN_RE.test(sentence) && INTERN_RE.test(r.title)));
    if (named.length === 0) continue;
    let rest = sentence;
    for (const r of named) for (const name of [r.title, r.company]) rest = rest.split(name).join(" ");
    const backing = named.map((r) => r.backing).join("\n");
    if (termsIn(rest).some((t) => !isSupported(t, backing))) return "UNSUPPORTED_ATTRIBUTION";
  }
  return null;
}
