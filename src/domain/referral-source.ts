/** "How did you hear about us?": the spellings forms use for one source. Pure. */

export type SourceGroup = "job_board" | "company_site" | "linkedin" | "handshake" | "university" | "referral";

/** Where ApplyOS itself found the job: the company's own board (or a pasted company link), or a list such as SimplifyJobs. */
export type JobOrigin = "company_site" | "job_board";

const SYNONYMS: Readonly<Record<SourceGroup, readonly string[]>> = {
  job_board: ["Job Board", "Online Job Board", "Job Posting Site", "Job Site", "Job Boards", "Internet Job Board", "Internet"],
  company_site: ["Company Website", "Careers Page", "Company Careers Page", "Careers Site", "Career Site", "Company Career Site", "Careers Website", "Corporate Website", "Company Careers Site"],
  linkedin: ["LinkedIn"],
  handshake: ["Handshake"],
  university: ["University", "Career Fair", "University Career Fair", "College Career Fair", "Campus Event", "College / University"],
  referral: ["Referral", "Employee Referral"],
};

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

export function sourceGroup(source: string): SourceGroup | null {
  const n = norm(source);
  if (/\blinkedin\b/.test(n)) return "linkedin";
  if (/\bhandshake\b/.test(n)) return "handshake";
  if (/\b(university|college|campus|career fair|school)\b/.test(n)) return "university";
  if (/\b(referr\w*|friend|employee)\b/.test(n)) return "referral";
  if (/\b(job board|job site|job posting|simplify\w*|indeed|glassdoor|ziprecruiter|internet)\b/.test(n)) return "job_board";
  if (/\b(company|career|careers|corporate)\b.*\b(website|site|page)\b|\bwebsite\b/.test(n)) return "company_site";
  return null;
}

const NAMES_SCHOOL_RE = /\b(university|college|campus|school|alumni|career fair)\b/;
const NAMES_PERSON_RE = /\b(referr\w*|friend|employee)\b/;
const OWN_BOARD_RE = /\b(company|corporate|employer|careers?|our)( \w+)? (job|jobs) (board|site|page)\b/;

/**
 * Whether an option names another kind of source than the one wanted, though it holds its words: a "University Job Board"
 * is not the saved "Job board". Always false for a wanted text that is no source.
 */
export function otherSource(option: string, wanted: string): boolean {
  const group = sourceGroup(wanted);
  if (group === null) return false;
  const [o, w] = [norm(option), norm(wanted)];
  if ([NAMES_SCHOOL_RE, NAMES_PERSON_RE].some((re) => re.test(o) && !re.test(w))) return true;
  return group === "job_board" && OWN_BOARD_RE.test(o) && !OWN_BOARD_RE.test(w);
}

/** A saved source's other spellings. */
function spellings(source: string): string[] {
  const group = sourceGroup(source);
  return (
    group === null ? []
    : group === "linkedin" ? ["LinkedIn", ...SYNONYMS.job_board.slice(0, 3)]
    : group === "handshake" ? ["Handshake", "Job Board"]
    : group === "company_site" ? [...SYNONYMS.company_site, "Website"]
    : [...SYNONYMS[group]]
  );
}

/**
 * Candidates for a saved source: the saved text, its synonyms, then the user's second choice and its synonyms, then
 * "Other" last.
 */
export function referralCandidates(source: string, second?: string): string[] {
  const fallback = second ? [second, ...spellings(second)] : [];
  const seen = new Set<string>();
  return [source, ...spellings(source), ...fallback, "Other"].filter((c) => {
    const k = norm(c);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Candidates when nothing is saved: only where the job really came from, never "Other". */
export function originCandidates(origin: JobOrigin): string[] {
  return [...SYNONYMS[origin]];
}

/** Options that could be mistaken for the origin's own group ("Company job board" for a list, and the reverse). */
export function fitsOrigin(option: string, origin: JobOrigin): boolean {
  const n = norm(option);
  if (/\bother\b/.test(n)) return false;
  if (/\b(referr\w*|fair)\b/.test(n)) return false;
  return origin === "job_board" ? !/\b(company|career\w*|corporate|university|college)\b/.test(n) : !/\b(job (board|posting)|university|college|fair)\b/.test(n);
}
