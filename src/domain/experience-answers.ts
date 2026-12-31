/**
 * Pure: the two questions answered from the dated history rather than a saved value: "how many years of experience" (no
 * technology named: the profile holds no per-technology data) and "highest level of education". Never put to a model.
 */
import type { ResumeData } from "@/db/types";

const clean = (label: string): string => label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const YEARS_RE =
  /^(?:(?:please )?(?:tell us |list |enter )?how many years of |total years of |years of )(?:(?:relative|relevant|related|professional|total|overall|work|working|prior|paid|industry|full time|post graduate|postgraduate|post college) )*experience(?: do you have| have you had)?(?: (?:pertaining|related|relevant|applicable) (?:to|for) (?:this|the) (?:position|role|job|field)| (?:for|in) (?:this|the) (?:position|role|job|field))?(?: do you have)?(?: required)?$/;

const EXCLUDING_RE = / (?:(?:excluding|not including|not counting|outside of)(?: any)? (?:internships?|co ?ops?)(?: (?:and|or) (?:internships?|co ?ops?))?|non internship(?: experience)?|(?:post|after)(?: any)? internships?)\b/;
const FULL_TIME_RE = /\bfull time\b/;
const POST_GRADUATE_RE = /\b(?:post graduate|postgraduate|post college)\b/;

export const isExperienceYearsLabel = (label: string): boolean => YEARS_RE.test(clean(label).replace(EXCLUDING_RE, ""));

/** "(excluding internships)": only jobs whose title is not an internship, co-op or trainee post count. */
export const excludesInternships = (label: string): boolean => EXCLUDING_RE.test(clean(label)) || FULL_TIME_RE.test(clean(label)) || POST_GRADUATE_RE.test(clean(label));

/** "Post-graduate experience": nothing done before the degree counts. */
export const countsAfterDegree = (label: string): boolean => POST_GRADUATE_RE.test(clean(label));

/** "Experience with software engineering": the field, asked about as a whole; a named tool is another question. */
const SOFTWARE_YEARS_RE = /^how many years of (?:professional |work |relevant )?(?:experience do you have (?:with|in|doing) )?software (?:engineering|development)(?: experience)?(?: do you have)?$|^how many years of (?:professional |work |relevant )?experience do you have as an? (?:professional |full time )?software (?:engineer|developer)$/;
const SOFTWARE_TITLE_RE = /\b(software|developer|programmer|full[- ]?stack|back[- ]?end|front[- ]?end|web (?:developer|engineer)|sde|swe)\b/i;

export const isSoftwareYearsLabel = (label: string): boolean => SOFTWARE_YEARS_RE.test(clean(label).replace(EXCLUDING_RE, ""));

/** Months in jobs whose title is a software one. Null when none is: other titles may still have been. */
export function monthsInSoftware(work: ResumeData["work"], now: Date, internships = true): number | null {
  if (!internships) {
    const jobs = work.filter((job) => !INTERN_TITLE_RE.test(job.title ?? ""));
    // A job with another title may still have been a software one: the user's to say.
    return jobs.length === 0 ? 0 : monthsInSoftware(jobs, now);
  }
  return monthsWorked(work.filter((job) => SOFTWARE_TITLE_RE.test(job.title ?? "")), now);
}

const AT_LEAST_RE =
  /^do you have (over|more than|at least|a minimum of)? ?(\d{1,2}) (?:or more )?years? of (?:relevant |related |prior |total |paid )*(?:(?:full time |professional |industry |work )+)experience$/;

/**
 * "Do you have over 2 years of industry work experience (non-internship)?": the years, and whether more than that is
 * asked. Null when internships are not ruled out: whether those count is the user's to say.
 */
export function yearsThreshold(label: string): { years: number; over: boolean } | null {
  if (!excludesInternships(label)) return null;
  const m = AT_LEAST_RE.exec(clean(label.replace(/(\d)\s*\+/g, "$1 or more")).replace(EXCLUDING_RE, "").trim());
  return m ? { years: Number(m[2]), over: m[1] === "over" || m[1] === "more than" } : null;
}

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

/** "Highest degree earned (or expected prior to start date)" takes the one still running. */
const OR_EXPECTED_RE = /\b(?:or|and) (?:is )?(?:currently )?(?:expected|anticipated|in progress|pursuing|being pursued)\b/;
export const asksCompleted = (label: string): boolean => !OR_EXPECTED_RE.test(clean(label)) && /\b(completed|obtained|earned|attained|achieved|received|hold)\b/.test(clean(label));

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
  const t = option.toLowerCase().replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim()
    // "6 mos - 2 years": months as part of a year.
    .replace(/(\d+)\s*(?:mos?|months?)\b\.?/g, (_, n: string) => String(Number(n) / 12));
  let m: RegExpExecArray | null;
  if (/^(none|no experience)$/.test(t)) return { lo: 0, hi: 0, openHi: false };
  if ((m = /(?:less than|under|fewer than|<)\s*(\d+(?:\.\d+)?)/.exec(t))) return { lo: 0, hi: Number(m[1]), openHi: true };
  if ((m = /(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)/.exec(t))) return { lo: Number(m[1]), hi: Number(m[2]), openHi: false };
  if ((m = /(?:more than|over|>)\s*(\d+)/.exec(t))) return { lo: Number(m[1]) + 1 / 12, hi: Infinity, openHi: false };
  if ((m = /(\d+)\s*(?:\+|(?:years? )?(?:or|and) (?:more|above|over))/.exec(t))) return { lo: Number(m[1]), hi: Infinity, openHi: false };
  if ((m = /^(\d+)(?: years?| yrs?)?$/.exec(t))) return { lo: Number(m[1]), hi: Number(m[1]) + 1, openHi: true };
  return null;
}

/** A list not read yet is matched on the page against this: "0" for none, else the text a box would take. */
export const yearsValue = (months: number): string => (months === 0 ? "0" : months < 12 ? `${yearsText(months)} (${months} months)` : yearsText(months));

export function yearsChoice(value: string, options: readonly string[]): number | null {
  const part = /\((\d+) months\)/.exec(value)?.[1];
  const months = part ? Number(part) : /^less than 1\b/i.test(value) ? 6 : /^\d+$/.test(value) ? Number(value) * 12 : null;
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
