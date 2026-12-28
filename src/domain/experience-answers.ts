/**
 * Pure: the two questions answered from the dated history rather than a saved value: "how many years of experience" (no
 * technology named: the profile holds no per-technology data) and "highest level of education". Never put to a model.
 */
import type { ResumeData } from "@/db/types";

const clean = (label: string): string => label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const YEARS_RE =
  /^(?:(?:please )?(?:tell us |list |enter )?how many years of |total years of |years of )(?:(?:relative|relevant|related|professional|total|overall|work|working|prior|paid|industry) )*experience(?: do you have| have you had)?(?: (?:pertaining|related|relevant|applicable) (?:to|for) (?:this|the) (?:position|role|job|field)| (?:for|in) (?:this|the) (?:position|role|job|field))?(?: do you have)?(?: required)?$/;

const EXCLUDING_RE = / (?:excluding|not including|not counting|outside of)(?: any)? (?:internships?|co ?ops?)(?: (?:and|or) (?:internships?|co ?ops?))?\b/;

export const isExperienceYearsLabel = (label: string): boolean => YEARS_RE.test(clean(label).replace(EXCLUDING_RE, "")) || isSoftwareYearsLabel(label);

/**
 * "... professional software engineering experience": all jobs together are an upper bound on it, so only "under a
 * year" can be said from the history.
 */
const SOFTWARE_YEARS_RE =
  /^(?:(?:please )?(?:tell us |list |enter )?how many years of |total years of |years of )(?:(?:relevant|professional|total|work|prior|paid|industry|full time) )*(?:software )(?:engineering |development )?experience(?: do you have)?$/;
export const isSoftwareYearsLabel = (label: string): boolean => SOFTWARE_YEARS_RE.test(clean(label).replace(EXCLUDING_RE, "")) && /\b(professional|industry|work|paid)\b/.test(clean(label));

/** "(excluding internships)": only jobs whose title is not an internship, co-op or trainee post count. */
export const excludesInternships = (label: string): boolean => EXCLUDING_RE.test(clean(label));

const INTERN_TITLE_RE = /\b(intern|interns|internship|co[- ]?op|trainee|apprentice)\b/i;

/** Months in jobs that were not internships: none = 0. */
export function monthsOutsideInternships(work: ResumeData["work"], now: Date): number | null {
  const jobs = work.filter((job) => !INTERN_TITLE_RE.test(job.title ?? ""));
  return jobs.length === 0 ? 0 : monthsWorked(jobs, now);
}

export function isHighestEducationLabel(label: string): boolean {
  const n = clean(label);
  return /\bhighest (level of |completed )?(education|degree)\b|\bhighest (education|degree) level\b/.test(n) && !/\b(gpa|grade point|parent|school did|where)\b/.test(n);
}

export const asksCompleted = (label: string): boolean => /\b(completed|obtained|earned|attained|achieved|received|hold)\b/.test(clean(label));

const MONTH = /^(\d{4})-(\d{2})/;
const monthIndex = (v: string | null | undefined): number | null => {
  const m = v ? MONTH.exec(v) : null;
  return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
};

/** Distinct months worked (both ends counted, overlaps once). Null without a single dated job. */
export function monthsWorked(work: ResumeData["work"], now: Date): number | null {
  const today = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const months = new Set<number>();
  let dated = false;
  for (const job of work) {
    const start = monthIndex(job.startDate);
    if (start === null) continue;
    dated = true;
    const end = Math.min(monthIndex(job.endDate) ?? today, today);
    for (let m = start; m <= end; m++) months.add(m);
  }
  return dated ? months.size : null;
}

export const yearsText = (months: number): string => (months < 12 ? "Less than 1 year" : String(Math.floor(months / 12)));

function range(option: string): { lo: number; hi: number; openHi: boolean } | null {
  const t = option.toLowerCase().replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
  let m: RegExpExecArray | null;
  if (/^(none|no experience)$/.test(t)) return { lo: 0, hi: 0, openHi: false };
  if ((m = /(?:less than|under|fewer than|<)\s*(\d+)/.exec(t))) return { lo: 0, hi: Number(m[1]), openHi: true };
  if ((m = /(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)/.exec(t))) return { lo: Number(m[1]), hi: Number(m[2]), openHi: false };
  if ((m = /(?:more than|over|>)\s*(\d+)/.exec(t))) return { lo: Number(m[1]) + 1 / 12, hi: Infinity, openHi: false };
  if ((m = /(\d+)\s*(?:\+|(?:years? )?(?:or|and) (?:more|above|over))/.exec(t))) return { lo: Number(m[1]), hi: Infinity, openHi: false };
  if ((m = /^(\d+)(?: years?| yrs?)?$/.exec(t))) return { lo: Number(m[1]), hi: Number(m[1]) + 1, openHi: true };
  return null;
}

/** A list not read yet is matched on the page against this: "0" for none, else the text a box would take. */
export const yearsValue = (months: number): string => (months === 0 ? "0" : yearsText(months));

export function yearsChoice(value: string, options: readonly string[]): number | null {
  const months = /^less than 1\b/i.test(value) ? 6 : /^\d+$/.test(value) ? Number(value) * 12 : null;
  const option = months === null ? null : yearsOption(months, options);
  return option === null ? null : options.indexOf(option);
}

/** The range holding this much experience; a shared boundary takes the higher one. Null when none does. */
export function yearsOption(months: number, options: readonly string[]): string | null {
  const years = months / 12;
  const at = (value: number) =>
    options
      .map((option) => ({ option, r: range(option) }))
      .filter(({ r }) => r !== null && value >= r.lo && (r.openHi ? value < r.hi : value <= r.hi))
      .sort((a, b) => (b.r?.lo ?? 0) - (a.r?.lo ?? 0))[0]?.option;
  // "1-2", "3-5" leave a gap: a part year counts as the whole years finished.
  return at(years) ?? at(Math.floor(years)) ?? null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** A degree counts as completed once its end month is over. */
export const isCompleted = (endDate: string | null | undefined, now: Date): boolean => {
  const end = monthIndex(endDate);
  return end !== null && end < now.getUTCFullYear() * 12 + now.getUTCMonth();
};

export function expectedText(endDate: string | null | undefined): string {
  const m = endDate ? MONTH.exec(endDate) : null;
  return m ? `expected ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "in progress";
}
