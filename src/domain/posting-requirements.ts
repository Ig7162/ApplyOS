/**
 * What a captured posting plainly requires, by rule. Pure and conservative: anything unclear is "not known". The text is
 * untrusted page content and is never logged.
 */
import type { EDUCATION_LEVELS } from "@/db/types";

export type EducationLevel = (typeof EDUCATION_LEVELS)[number];

export const CLEARANCE_WARNING = "This job asks for an active security clearance";

const CLEARANCE_ASK = /\b(active|current)\b[^.\n]{0,40}\bclearance\b|\bclearance\b[^.\n]{0,20}\brequired\b|\bmust (have|hold|possess)\b[^.\n]{0,30}\bclearance\b/i;
const CLEARANCE_SOFT =
  /\b(no|not|without)\b[^.\n]{0,40}\bclearance\b|\bclearance\b[^.\n]{0,40}\b(not (required|needed|necessary)|preferred|a plus|is a bonus)\b|\b(ability|able|eligib\w+|willing\w*) to (obtain|get|acquire)\b|\bpreferred\b|\bnice to have\b/i;

/** The posting asks for a clearance already held (not one that can be obtained, nor a preference). */
export function asksActiveClearance(posting: string): boolean {
  return posting.split(/[.\n;!?]+/).some((line) => CLEARANCE_ASK.test(line) && !CLEARANCE_SOFT.test(line));
}

const LEVELS: ReadonlyArray<readonly [EducationLevel, RegExp]> = [
  ["high_school", /\bhigh school\b|\bged\b/i],
  ["associate", /\bassociate(['\u2019]?s)? degree\b|\bassociate['\u2019]s\b/i],
  ["bachelor", /\bbachelor(['\u2019]?s)?\b|\bb\.s\.(?!\w)|\bbs\/ba\b|\bba\/bs\b/i],
  ["master", /\bmaster['\u2019]s\b|\bmasters? degree\b/i],
  ["doctorate", /\bph\.?d\b|\bdoctorate\b|\bdoctoral\b/i],
];
const OPTIONAL_LINE = /\b(preferred|a plus|nice to have|bonus|desired|ideally)\b/i;
const STUDYING_LINE = /\b(pursuing|enrolled|working toward\w*|expected graduation|graduating)\b/i;
/** The line names a field of study. */
const FIELD_LINE = /\b(degree|bachelor['\u2019]?s?|master['\u2019]?s?|b\.s\.|ph\.?d)( degree)? in\b/i;

/**
 * The education level the posting requires. Undefined when none is stated, when it asks for students, or when a line
 * names a field of study that does not list the candidate's own.
 */
export function requiredEducation(posting: string, field: string | undefined): EducationLevel | undefined {
  const mine = field?.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  let required: number | null = null;
  for (const line of posting.replace(/\bb\.s\./gi, "bs/ba").split(/\n|(?<=[.;!?])\s+/)) {
    const found = LEVELS.flatMap(([, re], i) => (re.test(line) ? [i] : []));
    if (found.length === 0 || OPTIONAL_LINE.test(line)) continue;
    if (STUDYING_LINE.test(line)) return undefined;
    if (FIELD_LINE.test(line) && !(mine && line.toLowerCase().includes(mine))) return undefined;
    // Levels on one line are alternatives ("Bachelor's or Master's"); separate lines each apply.
    required = Math.max(required ?? 0, Math.min(...found));
  }
  return required === null ? undefined : LEVELS[required]?.[0];
}
