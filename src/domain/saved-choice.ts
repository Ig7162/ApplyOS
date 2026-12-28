/**
 * Picks, from a form's own option texts, the one a saved answer (GPA, coding language, attestation, AI-tool use) stands
 * for. Pure. Null means no single clear option: the human chooses.
 */

import { yearsChoice } from "./experience-answers";
import { citizenOption } from "./work-status";
import { normalizeLabel } from "./form-field-mapping";
import { chooseAffirmativeOption } from "./acknowledgments";
import { chooseAiUsage, chooseAttestation } from "./compliance-answers";

export type SavedChoiceKind = "gpa" | "gpaNone" | "codingLanguage" | "attestation" | "aiUsage" | "acknowledge" | "relocation" | "citizenStatus" | "years" | "noClearance" | "graduation";

export const MAX_GPA = 5;
const GPA_RE = /^\d(\.\d{1,2})?$/;

const SCALED_GPA_RE = /^(\d(?:\.\d{1,2})?)(?:\s*\/\s*([45](?:\.\d{1,2})?))?$/;

/** The plain number of "3.4", "3.4/4.0" or "3.40 / 4.00" (4.0 or 5.0 scales). Null when malformed or above the scale or 5.0. */
export function normalizeGpa(value: string): string | null {
  const match = SCALED_GPA_RE.exec(value.trim());
  const gpa = match?.[1];
  if (gpa === undefined) return null;
  const scale = match?.[2] === undefined ? MAX_GPA : Math.min(Number(match[2]), MAX_GPA);
  return Number(gpa) <= scale ? gpa : null;
}

const NUM = String.raw`(\d(?:\.\d{1,2})?)`;
const RANGE_RE = new RegExp(`^${NUM}\\s*(?:-|\u2013|\u2014|to)\\s*${NUM}$`);
const AT_LEAST_RE = new RegExp(`^(?:${NUM}\\s*(?:\\+|(?:or|and) (?:higher|above|over|greater|more))|(?:above|over|at least|greater than)\\s*${NUM})$`);
const BELOW_RE = new RegExp(`^(?:(?:below|under|less than)\\s*${NUM}|${NUM}\\s*(?:or|and) (?:below|under|lower|less))$`);
/** "3.9 out of 4.0", "Below 3.0 / 4.0": the scale is not part of the value or range. */
const SCALE_TAIL_RE = /\s*(?:\bout of\b|\bon a\b|\/)\s*[45](?:\.0{1,2})?(?: scale)?$/;
const NONE_OPTION_RE = /^(?:other\s*\/\s*)?(?:not applicable|n\s*\/\s*a)\b/i;
/** "No clearance" in a list's words; a plain "not applicable" only when no option says it outright. */
const NO_CLEARANCE_RES = [
  /^(?:none(?: of the above)?|no (?:active |current )?(?:(?:us |government |dod |security )){0,2}clearance(?: held)?|i (?:do not|dont) (?:currently )?(?:have|hold|possess) (?:an? )?(?:(?:active|current|security) ){0,2}clearance)$/,
  /^(?:n a|not applicable)$/,
];

function chooseNoClearance(options: readonly string[]): number | null {
  const words = options.map(plain);
  for (const re of NO_CLEARANCE_RES) {
    const hits = words.flatMap((o, i) => (re.test(o) ? [i] : []));
    if (hits.length > 0) return hits.length === 1 ? (hits[0] ?? null) : null;
  }
  return null;
}

/** The lowest GPA an option covers when `gpa` falls in it, else null. */
function gpaFloor(option: string, gpa: number): number | null {
  const o = option.toLowerCase().replace(/\s+/g, " ").trim().replace(SCALE_TAIL_RE, "");
  if (GPA_RE.test(o)) {
    if (Number(o) === gpa) return gpa;
    // A one-decimal choice also stands for what rounds DOWN to it (3.87 is "3.8"), never up.
    const tenth = Math.floor(Math.round(gpa * 100) / 10) / 10;
    return /^\d\.\d$/.test(o) && Number(o) === tenth ? tenth : null;
  }
  const range = RANGE_RE.exec(o);
  if (range) {
    const [low, high] = [Number(range[1]), Number(range[2])].sort((a, b) => a - b);
    return low !== undefined && high !== undefined && gpa >= low && gpa <= high ? low : null;
  }
  const atLeast = AT_LEAST_RE.exec(o);
  if (atLeast) {
    const low = Number(atLeast[1] ?? atLeast[2]);
    // "above 3.5" excludes 3.5 itself.
    const strict = /^(above|over|greater than)\b/.test(o);
    return (strict ? gpa > low : gpa >= low) ? low : null;
  }
  const below = BELOW_RE.exec(o);
  if (below) {
    const high = Number(below[1] ?? below[2]);
    return (below[1] !== undefined ? gpa < high : gpa <= high) ? 0 : null;
  }
  return null;
}

/** Ranges that share a boundary ("3.0-3.5", "3.5-4.0"): the higher one wins. */
function chooseGpa(options: readonly string[], value: string): number | null {
  const gpa = Number(value);
  const hits = options.flatMap((o, i) => {
    const floor = gpaFloor(o, gpa);
    return floor === null ? [] : [{ i, floor }];
  });
  const top = Math.max(...hits.map((h) => h.floor));
  const best = hits.filter((h) => h.floor === top);
  return best.length === 1 ? (best[0]?.i ?? null) : null;
}

/** Keeps "C", "C++" and "C#" apart, which plain option matching (punctuation dropped) does not. */
function languageWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/c\+\+/g, " cpp ")
    .replace(/c#/g, " csharp ")
    .replace(/\bgolang\b/g, "go")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const dropVersion = (words: string): string => words.replace(/( \d+)+$/, "");

/** Version parts of "python 3 12", compared number by number. */
const versionOf = (words: string): number[] => words.slice(dropVersion(words).length).trim().split(" ").map(Number);
const newer = (a: number[], b: number[]): boolean => {
  const i = Array.from({ length: Math.max(a.length, b.length) }, (_, n) => n).find((n) => (a[n] ?? 0) !== (b[n] ?? 0));
  return i !== undefined && (a[i] ?? 0) > (b[i] ?? 0);
};

/** The one highest of several versions of one language; null when they are not that. */
function latestVersion(hits: readonly number[], words: readonly string[]): number | null {
  if (new Set(hits.map((i) => dropVersion(words[i] ?? ""))).size !== 1) return null;
  const sorted = [...hits].sort((a, b) => (newer(versionOf(words[a] ?? ""), versionOf(words[b] ?? "")) ? -1 : 1));
  const [first, second] = sorted;
  if (first === undefined || second === undefined) return first ?? null;
  return newer(versionOf(words[first] ?? ""), versionOf(words[second] ?? "")) ? first : null;
}

/** The saved preference read as an ordered list: "Python, Java", "C/C++", "Go or Rust". */
export function codingLanguages(value: string): string[] {
  return value
    .replace(/\bpl\s*\/\s*sql\b/gi, "PL SQL")
    .split(/\s*(?:,|;|\/|&|\band\b|\bor\b)\s*/i)
    .map((v) => v.trim())
    .filter((v) => v !== "");
}

/** The whole saved text as one name ("C/C++" offered as such), else the first of its languages that fits one option. */
function chooseFromLanguages(options: readonly string[], value: string): number | null {
  for (const wanted of [value, ...codingLanguages(value)]) {
    const hit = chooseCodingLanguage(options, wanted);
    if (hit !== null) return hit;
  }
  return null;
}

/** Kinds whose saved value is not the option's wording: the review shows the option that was picked. */
export const SHOWS_PICKED: ReadonlySet<SavedChoiceKind> = new Set(["codingLanguage", "years", "noClearance", "gpaNone", "citizenStatus", "graduation"]);

/** What to type into a searching dropdown: one language, never the whole list. */
export const searchTextFor = (kind: SavedChoiceKind, value: string): string => (kind === "codingLanguage" ? (codingLanguages(value)[0] ?? value) : value);

/** Exact name first; else the only option holding the name as whole words ("Python" and "Python 3", either way). */
function chooseCodingLanguage(options: readonly string[], value: string): number | null {
  const wanted = languageWords(value);
  if (!wanted) return null;
  const words = options.map(languageWords);
  const tests: Array<(o: string) => boolean> = [
    (o) => o === wanted,
    (o) => ` ${o} `.includes(` ${wanted} `),
    (o) => o !== "" && o === dropVersion(wanted),
  ];
  for (const test of tests) {
    const hits = words.flatMap((o, i) => (test(o) ? [i] : []));
    if (hits.length === 1) return hits[0] ?? null;
    // Several: only versions of one language, for a saved name that names none.
    if (hits.length > 0) return wanted === dropVersion(wanted) ? latestVersion(hits, words) : null;
  }
  return null;
}

const LIVES_THERE_RE = /\b(already|currently (live|located|reside|based)|local|i live)\b/;
/** "I live there or am willing to move", "No, but I am open to relocating": willing, whatever else it says. */
const WILLING_ANYWAY_RE = /\b(or|but)( i)?( am| im| would| will)?( be)? (willing|open|able|planning|happy) to (relocat\w*|move)\b/;

const ABROAD = "(?:internationally|international|abroad|overseas|outside (?:of )?(?:the )?(?:us|usa|united states|country)|non ?(?:us|usa|domestic))";
const NOT_ABROAD_RE = new RegExp(`\\b(?:not|no|excluding|except)\\b(?: \\w+){0,3}? ${ABROAD}\\b`, "g");
const ABROAD_RE = new RegExp(`\\b(?:${ABROAD}|world ?wide|global(?:ly)?|in the world|any country|other countr(?:y|ies))\\b`);
const US_ONLY_RE = /\b(domestic(?:ally)?|(?:with)?in the (?:us|usa|united states)|us (?:only|based|locations?)|united states only|(?:us|usa) domestic)\b/;
const plain = (text: string): string =>
  text.toLowerCase().replace(/u\.s\.(a\.)?/g, "us").replace(/['\u2019]/g, "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

/**
 * Whether an option (or a question) reaches beyond the United States. A saved plain "willing to relocate" never agreed
 * to that, so such a choice is left to the user.
 */
export const coversAbroad = (text: string): boolean => ABROAD_RE.test(plain(text).replace(NOT_ABROAD_RE, " "));

/** "Yes, I am open to relocation", "I'm willing to relocate", "No, I'm not open to ...": the one clear option. */
function chooseRelocation(options: readonly string[], yes: boolean): number | null {
  const words = options.map(plain);
  const hits = words.flatMap((o, i) => {
    if (yes && coversAbroad(options[i] ?? "")) return [];
    if (/\bno preference\b/.test(o)) return [];
    if (WILLING_ANYWAY_RE.test(o) && !/\b(not|unable|unwilling|cannot|cant|wont) (be )?(willing|open|able|planning)\b/.test(o)) return yes ? [i] : [];
    if (LIVES_THERE_RE.test(o)) return [];
    const negative = /^no\b|\b(not|unable|unwilling|cannot|cant|dont|wont)\b/.test(o);
    const positive = !negative && /^yes\b|^(?:(?:i (?:am|would|will|can)(?: be)?|im) )?(?:open|willing|able|happy)\b|^i (?:would|will|can) relocate\b/.test(o);
    return (yes ? positive : negative && !/\bbut (i am |im )?(willing|open)\b/.test(o)) ? [i] : [];
  });
  if (hits.length <= 1) return hits[0] ?? null;
  const domestic = yes && options.some(coversAbroad) ? hits.filter((i) => US_ONLY_RE.test(words[i] ?? "")) : [];
  if (domestic.length === 1) return domestic[0] ?? null;
  const moving = hits.filter((i) => /\b(relocat\w*|move|moving)\b/.test(words[i] ?? ""));
  return moving.length === 1 ? (moving[0] ?? null) : null;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const NOT_LISTED_RE = /\b(?:not|isnt) listed\b|\bnone of (?:these|the above)\b/;

/** One month or term of one year, or a bare year: the months it covers. Null for anything else (a range, "or later"). */
function graduationMonths(option: string): { year: number; months: number[] } | null {
  const o = option.toLowerCase().replace(/[,.]/g, " ").replace(/\s+/g, " ").trim();
  let m = /^(\d{4})$/.exec(o);
  if (m) return { year: Number(m[1]), months: MONTHS.map((_, i) => i) };
  m = /^(0?[1-9]|1[0-2])\s?\/\s?(\d{4})$/.exec(o);
  if (m) return { year: Number(m[2]), months: [Number(m[1]) - 1] };
  m = /^([a-z]+) (\d{4})$/.exec(o);
  if (!m) return null;
  const word = m[1]!;
  const year = Number(m[2]);
  const month = MONTHS.findIndex((x) => x === word || x.slice(0, 3) === word || (word === "sept" && x === "september"));
  if (month >= 0) return { year, months: [month] };
  // Aug-Dec is Fall, Jan-May Spring, Jun-Jul Summer.
  const term = word === "spring" ? [0, 1, 2, 3, 4] : word === "summer" ? [5, 6] : word === "fall" || word === "autumn" ? [7, 8, 9, 10, 11] : null;
  return term ? { year, months: term } : null;
}

/**
 * The option holding a "December 2026" graduation. "Not listed" is chosen only when every other option is plainly
 * another month, term or year: anything that cannot be read might cover it.
 */
function chooseGraduation(options: readonly string[], value: string): number | null {
  const wanted = graduationMonths(value);
  if (!wanted || wanted.months.length !== 1) return null;
  const month = wanted.months[0]!;
  // The month named outright, whatever follows it ("December 2026 (expected)"), but not the start or end of a range.
  const named = new RegExp(`^(?:${MONTHS[month]}|${MONTHS[month]!.slice(0, 3)}) ${wanted.year}(?!\\d)(?!.*(?:\\d{4}|\\b(?:or|and|to|through|later|earlier|before|after)\\b))`);
  const outright = options.flatMap((o, i) => (named.test(plain(o)) ? [i] : []));
  if (outright.length === 1) return outright[0]!;
  const read = options.map((o) => (NOT_LISTED_RE.test(plain(o)) ? "notListed" as const : graduationMonths(o)));
  const hits = read.flatMap((r, i) => (r && r !== "notListed" && r.year === wanted.year && r.months.includes(month) ? [{ i, width: r.months.length }] : []));
  if (hits.length > 0) {
    const narrowest = Math.min(...hits.map((h) => h.width));
    const best = hits.filter((h) => h.width === narrowest);
    return best.length === 1 ? best[0]!.i : null;
  }
  const placeholder = /^\W*(select|choose|please|--)/i;
  if (read.some((r, i) => r === null && !placeholder.test(options[i] ?? ""))) return null;
  const notListed = read.flatMap((r, i) => (r === "notListed" ? [i] : []));
  return notListed.length === 1 ? notListed[0]! : null;
}

export function chooseSavedOption(kind: SavedChoiceKind, options: readonly string[], value: string): number | null {
  switch (kind) {
    case "gpa":
      return chooseGpa(options, value);
    case "gpaNone": {
      const hits = options.flatMap((o, i) => (NONE_OPTION_RE.test(o.trim()) ? [i] : []));
      return hits.length === 1 ? (hits[0] ?? null) : null;
    }
    case "codingLanguage":
      return chooseFromLanguages(options, value);
    case "attestation":
      return chooseAttestation(options, value === "Yes");
    case "aiUsage":
      return chooseAiUsage(options, value);
    case "acknowledge":
      return chooseAffirmativeOption(options);
    case "citizenStatus":
      return citizenOption(options.map(normalizeLabel));
    case "years":
      return yearsChoice(value, options);
    case "graduation":
      return chooseGraduation(options, value);
    case "noClearance":
      return chooseNoClearance(options);
    case "relocation":
      return chooseRelocation(options, value === "Yes");
  }
}
