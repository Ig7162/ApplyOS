import { anyEmployerOption, citizenOption, isExportStatusLabel, isWorkStatusLabel, isWorkStatusQuestion, usPersonOption } from "./work-status";
import { hasHardTerms, helpQuestion, isAgreementLabel, isBinding, isTitleLabel, HELP_MAX } from "./field-help";
import {
  ackAllowed,
  isDemographicConsentLabel,
  ackCategories,
  chooseAffirmativeOption,
  formatSignatureDate,
  isSignatureDateLabel,
  isSignatureLabel,
  type AckCategory,
  isBareAcknowledgment,
  isPureCertification,
} from "./acknowledgments";
import type { ResumeData } from "@/db/types";
import type { CandidateAnswers } from "./candidate-answers";
import { homeAddressPart } from "./home-address";
import { finalQuestion, isScreenOut, leadingQuestion, screenedQuestion } from "./preamble";
import { plainWording } from "./plain-wordings";
import { isNoAnswer } from "./empty-value";
import { isAboutAnotherParty, isHistorySection } from "./other-party";
import { companyKey } from "./company-match";
import { isOneTimeCodeLabel } from "./label-safety";
import { classifyComplianceQuestion, type ComplianceTopic } from "./compliance-answers";
import { areNeighbours, findRegion, usStateCode } from "./regions";
import { countriesNamed, countrySpellings, findCountry } from "./countries";
import {
  asksCompleted, countsAfterDegree, excludesInternships, expectedText, isCompleted, isExperienceYearsLabel, isHighestEducationLabel, isSoftwareYearsLabel, monthsInSoftware, monthsOutsideInternships, monthsWorked, yearsOption,
  yearsText, yearsThreshold, yearsValue,
} from "./experience-answers";
import { fitsOrigin, originCandidates, otherSource, referralCandidates } from "./referral-source";
import { classifyScreeningQuestion, type ScreeningQuestion } from "./saved-screening";
import {
  allInterestOptions,
  choiceLimit,
  classifyRanked,
  formatLongDate,
  isOfferDeadlineLabel,
  offerDeadlineText,
  pickSavedAnswer,
  rankInterestOptions,
  rankLocationOptions,
  type PickSpec,
} from "./saved-answers";
import { chooseSavedOption, coversAbroad, type SavedChoiceKind, searchTextFor, normalizeGpa } from "./saved-choice";
import { isTextingQuestion, textingAnswer } from "./texting";
import { startDay, usDay } from "./work-days";
import { classifySetupQuestion, isSetupFactQuestion, setupAnswer, type SetupAnswer } from "./setup-questions";
import { mapEeoOptions, planEeo, type EeoAnswers, type EeoPick } from "./eeo-mapping";

/**
 * Pure mapping from a form field (as read from the page) to the answer we may give. No Playwright, no I/O.
 *
 * Rules of the game:
 * - Only answer from the candidate's own data. Anything else is NEEDS_HUMAN (required) or SKIP (optional).
 * - A select/radio answer must be one of the options the form offers. Never invent an option.
 * - EEO/demographic questions are answered only from the saved, consented EEO answers (see eeo-mapping.ts); without
 *   them they are never answered.
 */

export { referralCandidates };

export type FieldKind = "text" | "textarea" | "email" | "tel" | "url" | "select" | "combobox" | "checkbox" | "radio" | "file" | "unknown";

export interface FieldDescriptor {
  /** Opaque, stable id of the field within one page (the worker uses its CSS selector). */
  key: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  /** Visible option texts for select/radio. Comboboxes do not know theirs until opened. */
  options?: string[];
  /** A combobox that takes several values. */
  multi?: boolean;
  /** Inside the page's EEO/demographic section: only ever answered from consented EEO answers. */
  eeoSection?: boolean;
  placeholder?: string;
  /** A signature field sits right next to this one (so a bare "Date" means today). */
  besideSignature?: boolean;
  nearbyText?: string;
  /** The page heading above the field: a work-history or school section's boxes are about that entry. */
  section?: string;
  /** The description under the question (field-help.ts). */
  help?: string;
  /** A box that takes only a date. */
  dateBox?: boolean;
}

export type NeedsHumanReason =
  | "NO_ANSWER" // we hold no value for this question
  | "NO_MATCHING_OPTION" // we have a value but the form does not offer a matching option
  | "UNKNOWN_QUESTION" // no rule recognizes this question
  | "UNSUPPORTED_FIELD" // consent boxes, file uploads other than the resume, and so on
  | "EEO"; // demographic question that is (unusually) required: the human chooses

export type MappingResult =
  | {
      kind: "VALUE";
      value: string | boolean | string[];
      /** Extra words the chosen combobox option must contain (e.g. the state). */
      hints?: string[];
      /** Other option texts to try, in order, when `value` matches no option (e.g. "Bachelor's Degree", "Bachelor"). */
      alt?: string[];
      /** "contains": an option holding the wanted text as whole words is accepted when it is the only one. */
      match?: ComboboxMatch;
      /** Combobox whose option is chosen from its listed texts by these rules (GPA ranges, coding language names). */
      choose?: SavedChoiceKind;
      /** Text input with suggestions: after typing, click the suggestion containing all these words (never invented). */
      suggest?: string[];
      /** Combobox whose option is picked from its listed texts by a saved ranked preference or start date. */
      pick?: PickSpec;
      /** A school combobox: `alt` ends with the "Other" options, to be picked only when the school is not listed. */
      school?: boolean;
      /** An agreement made for the user because they opted in. */
      ack?: AckCategory[];
      /** Goes in, and is marked for the user to check. */
      flag?: "check";
      /** Combobox candidates (of `alt`) that are marked for checking if one of them is what matches. */
      checkIf?: string[];
    }
  /** Combobox EEO answer: try each pick in turn (several only for a multi-select); `declineIfNone` when no pick matched. */
  | { kind: "EEO_PICKS"; picks: EeoPick[]; declineIfNone: EeoPick | null }
  | { kind: "FILE"; which: "resume" }
  | { kind: "SKIP" }
  | { kind: "NEEDS_HUMAN"; reason: NeedsHumanReason };

/** Lowercase, drop asterisks and "(required)", turn punctuation into spaces, collapse whitespace. */
export function normalizeLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/\(\s*required\s*\)/g, " ")
    .replace(/[*\u2731]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const YES = new Set(["yes", "y", "true"]);
const NO = new Set(["no", "n", "false"]);

function uniqueOrNull<T>(items: T[]): T | null {
  return items.length === 1 ? items[0] : null;
}

/** Picks the option for a yes/no answer ("Yes", "Yes, I am", "No", "No, I do not ..."). Null unless exactly one fits. */
export function matchYesNoOption(options: string[], yes: boolean): string | null {
  const set = yes ? YES : NO;
  const lead = yes ? /^yes\s*([,.:;(\-\u2013\u2014]|$)/i : /^no\s*([,.:;(\-\u2013\u2014]|$)/i;
  // "No preference" must not count as "No": a long form needs punctuation right after the word.
  const hits = options.filter((o) => set.has(normalizeLabel(o)) || lead.test(o.trim()));
  return uniqueOrNull(hits);
}

/** Exact (normalized) match first, then a unique whole-word containment. Null when there is no single clear match. */
export function matchOption(options: string[], candidates: string[]): string | null {
  const wanted = candidates.map(normalizeLabel).filter(Boolean);
  if (wanted.length === 0) return null;
  const exact = options.filter((o) => wanted.includes(normalizeLabel(o)));
  if (exact.length >= 1) return exact[0];
  const contains = options.filter((o) => {
    const padded = ` ${normalizeLabel(o)} `;
    return wanted.some((w) => padded.includes(` ${w} `) && !otherSource(o, w));
  });
  return uniqueOrNull(contains);
}

/** Like matchOption, but tries the candidates one by one, in order. */
function firstMatch(options: string[], candidates: string[]): string | null {
  for (const c of candidates) {
    const hit = matchOption(options, [c]);
    if (hit) return hit;
  }
  return null;
}

export type ComboboxMatch = "exact" | "contains";

const TOKEN_STOPWORDS: ReadonlySet<string> = new Set(["of", "the", "at", "and", "in", "for"]);
export const TOKEN_OVERLAP_MIN = 0.6;

/**
 * Option-text normalization for comparing against what a menu shows: lowercase, apostrophes dropped ("Bachelor's" ->
 * "bachelors"), every other punctuation mark (dashes, slashes, commas, dots, parentheses, "+") turned into a space.
 */
export function normalizeOptionText(text: string): string {
  return text
    .toLowerCase()
    .replace(/['\u2019\u2018`]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Singular-ish stem of one normalized word: "bachelors" -> "bachelor". */
function stemWord(word: string): string {
  return word.length > 3 && /s$/i.test(word) ? word.slice(0, -1) : word;
}

/** Words that may follow a degree's name in an option ("Bachelor's Degree"). */
const DEGREE_TAIL: ReadonlySet<string> = new Set(["degree", "degrees"]);
/** Words too generic to identify an option by themselves (never matched on a first word alone). */
const GENERIC_FIRST: ReadonlySet<string> = new Set(["university", "college", "school", "institute", "state", "united"]);

const QUERY_STOPWORDS: ReadonlySet<string> = new Set(["university", "of", "the", "college", "degree", "and", "at", "in", "state"]);

/**
 * Texts to type into a react-select (which filters by case-insensitive SUBSTRING of the option label, punctuation
 * included): `wanted`, then each alternate, then progressively shorter fallbacks derived from `wanted` (the part before
 * " - " / "," / "(", the longest distinctive word, the first word, its stem). Ordered and de-duplicated.
 */
export function searchQueries(wanted: string, alts: string[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (q: string | undefined): void => {
    const t = (q ?? "").replace(/\s+/g, " ").trim();
    const k = t.toLowerCase();
    if (t.length < 2 || seen.has(k)) return;
    seen.add(k);
    out.push(t);
  };
  add(wanted);
  for (const a of alts) if (!isOtherSchoolOption(a)) add(a);

  add(wanted.split(/ - |,|\(/)[0]);
  const words = wanted
    .split(/[\s/]+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").replace(/['\u2019]s$/i, ""))
    .filter((w) => w.length >= 2);
  const distinctive = words.filter((w) => !QUERY_STOPWORDS.has(w.toLowerCase()));
  const longest = distinctive.reduce<string | undefined>((best, w) => (best === undefined || w.length > best.length ? w : best), undefined);
  add(longest);
  add(words[0]);
  if (words[0]) add(stemWord(words[0]));
  // A school with an "Other" fallback: search every name's most telling word ("Wilmington") before giving up on it, and
  // only then "Other" (which also lists "Other school", and so on).
  if (alts.some(isOtherSchoolOption)) {
    for (const name of [wanted, ...alts.filter((a) => !isOtherSchoolOption(a))]) add(tellingWord(name));
    for (const q of ["Other", "Not listed"]) if (alts.includes(q)) add(q);
  }
  return out;
}

/** Significant words of a name: stopwords are dropped for scoring only. */
function significantTokens(text: string): Set<string> {
  return new Set(normalizeOptionText(text).split(" ").filter((t) => t !== "" && !TOKEN_STOPWORDS.has(t)));
}

/**
 * Token-overlap fallback (schools): the option with the highest Jaccard overlap of significant words, at least
 * TOKEN_OVERLAP_MIN, strictly better than every other option, and one word set must contain the other (so "...Carolina
 * Wilmington" never lands on "...Carolina at Charlotte"). Null otherwise.
 */
function chooseByTokenOverlap(optionTexts: string[], wanted: string): number | null {
  const w = significantTokens(wanted);
  if (w.size === 0) return null;
  let best = -1;
  let bestScore = 0;
  let tie = false;
  optionTexts.forEach((text, i) => {
    const o = significantTokens(text);
    if (o.size === 0) return;
    const inter = [...w].filter((t) => o.has(t)).length;
    const nested = inter === w.size || inter === o.size;
    const score = inter / (w.size + o.size - inter);
    if (!nested || score < TOKEN_OVERLAP_MIN) return;
    if (score > bestScore) {
      best = i;
      bestScore = score;
      tie = false;
    } else if (score === bestScore) {
      tie = true;
    }
  });
  return best >= 0 && !tie ? best : null;
}

/**
 * For comboboxes: given the option texts visible after typing, pick the one that is `wanted` (never a different text
 * that merely contains it). Comparison ignores case, apostrophes and punctuation. Order: unique exact match; with
 * hints, a unique option starting with `wanted` that holds every hint; otherwise `wanted` + only a dial code
 * ("United States +1"), else a unique option starting with `wanted`
 * as whole words ("he/him" -> "He/him/his", "United States" -> "United States +1"); a unique "<stem> Degree" option
 * for a first word with the same stem ("Bachelor of Science" -> "Bachelor's Degree"); in "contains" mode a unique
 * whole-word containment; finally the token-overlap fallback. Null when there is no single clear winner.
 */
export function chooseComboboxOption(optionTexts: string[], wanted: string, hints: string[] = [], match: ComboboxMatch = "exact"): number | null {
  const w = normalizeOptionText(wanted);
  if (!w) return null;
  // "No answer" is what a list shows when nothing was chosen: "No" never lands on it.
  const all = optionTexts.map((t) => (isNoAnswer(t) && normalizeOptionText(t) !== w ? "" : normalizeOptionText(t)));
  const exact = all.flatMap((n, i) => (n === w ? [i] : []));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  // Another kind of source that shares the wanted one's words is no match by any looser step.
  const norm = all.map((n) => (otherSource(n, w) ? "" : n));
  const hs = hints.map(normalizeOptionText).filter(Boolean);
  if (hs.length > 0) {
    const starts = norm.flatMap((n, i) => (n.startsWith(`${w} `) && hs.every((h) => ` ${n} `.includes(` ${h} `)) ? [i] : []));
    return starts.length === 1 ? starts[0] : null;
  }
  const dial = norm.flatMap((n, i) => (n.startsWith(`${w} `) && /^\d+( \d+)*$/.test(n.slice(w.length + 1)) ? [i] : []));
  if (dial.length === 1) return dial[0];
  if (dial.length > 1) return null;
  const wStem = stemWord(w.split(" ")[0] ?? "");
  if (wStem.length >= 5 && !GENERIC_FIRST.has(wStem)) {
    const stemHits = norm.flatMap((n, i) => {
      const t = n.split(" ");
      return stemWord(t[0] ?? "") === wStem && t.length > 1 && t.slice(1).every((x) => DEGREE_TAIL.has(x)) ? [i] : [];
    });
    if (stemHits.length === 1) return stemHits[0];
    if (stemHits.length > 1) return null;
  }
  const prefixed = norm.flatMap((n, i) => (n.startsWith(`${w} `) ? [i] : []));
  if (prefixed.length === 1) return prefixed[0];
  if (prefixed.length > 1) return null;
  if (match === "contains") {
    const contains = norm.flatMap((n, i) => (` ${n} `.includes(` ${w} `) ? [i] : []));
    if (contains.length === 1) return contains[0];
    if (contains.length > 1) return null;
  }
  return chooseByTokenOverlap(norm, wanted);
}

// ---------- spoken languages ----------

const LANGUAGE_RE = /\blanguage(s)?\b.*\b(speak|skill|fluent|proficien)|\b(speak|fluent|proficien\w*)\b.*\blanguage/;
/** Programming languages, and questions asking how well rather than which, are not answered from the spoken list. */
const NOT_SPOKEN_RE = /\b(programming|coding|scripting|computer|software|markup|query|sign)\b|\b(level|rate|how (well|fluent|proficient))\b/;

/** "Which languages do you speak?", "Language Skill(s) (Check all that apply)" and the like. */
export function isSpokenLanguageLabel(label: string): boolean {
  const n = normalizeLabel(label);
  // A bare "Language" box in a languages section.
  return n === "language" || (LANGUAGE_RE.test(n) && !NOT_SPOKEN_RE.test(n));
}

/** Does this option name the language, as a whole word ("English (ENG)" names "English")? "Not ..." options never do. */
function namesLanguage(option: string, language: string): boolean {
  const o = normalizeLabel(option);
  const l = normalizeLabel(language);
  return l !== "" && ` ${o} `.includes(` ${l} `) && !/\b(no|not|none|non)\b/.test(o);
}

/** Every option naming any saved language, in the page's order (for "check all that apply"). */
export function matchLanguageOptions(options: readonly string[], languages: readonly string[]): string[] {
  return options.filter((o) => languages.some((l) => namesLanguage(o, l)));
}

/** For a single choice: the option for the FIRST saved language; an exact or unique leading match, else unique. */
export function matchFirstLanguageOption(options: readonly string[], languages: readonly string[]): string | null {
  const first = languages[0];
  if (first === undefined) return null;
  const l = normalizeLabel(first);
  const hits = options.filter((o) => namesLanguage(o, first));
  return (
    hits.find((o) => normalizeLabel(o) === l) ??
    uniqueOrNull(hits.filter((o) => normalizeLabel(o).startsWith(`${l} `))) ??
    uniqueOrNull(hits)
  );
}

function mapLanguages(f: FieldDescriptor, languages: string[] | undefined): MappingResult {
  const first = languages?.[0];
  if (!languages || first === undefined) return unanswered(f, "NO_ANSWER");
  if (f.kind === "select" || f.kind === "radio") {
    const o = matchFirstLanguageOption(f.options ?? [], languages);
    return o === null ? unanswered(f, "NO_MATCHING_OPTION") : { kind: "VALUE", value: o };
  }
  if (f.kind === "combobox") return { kind: "VALUE", value: f.multi ? [...languages] : first, match: "contains" };
  if (TEXT_KINDS.has(f.kind)) return { kind: "VALUE", value: languages.join(", ") };
  return unanswered(f, "UNSUPPORTED_FIELD");
}

// ---------- office attendance ----------

const OFFICE_PLACE_RE =
  /\b(in|from|into|to|at) (the |our |an |a )?([\p{L}\p{N}]+ ){0,3}(offices?|headquarters|hq)\b|\bin office\b|\bwork(ing)? (in |on )?(a )?hybrid\b|\bhybrid (arrangement|policy|basis|office)\b|\boffice (days|attendance)\b|\banchor days\b|\bon ?site\b|\bin person\b|\bhybrid (work\w*|role|schedule|model|position|in)\b|\bopen to hybrid\b|\bcommut\w*\b/u;
const OFFICE_ASK_RE = /\b(able|willing|excited to work|open to|comfortable|can you|will you|commit|okay with|ok with)\b|\bwe work (from|in) (our |the )?offices? on\b/;
/** Not a yes/no attendance question, or one that also asks about something this answer does not cover. */
const NOT_OFFICE_RE =
  /^(what|which|where|how|why|when|please (describe|explain|list|select))\b|\b(relocat\w*|sponsor\w*|visa|authori[sz]ed|interview\w*|travel\w*|unable|not able|not willing|or remote\w*|remote or|microsoft|ms office)\b/;
const HYBRID_CUE_RE = /\bhybrid\b|\banchor days\b|\b([1-4]|one|two|three|four) (to [2-4] )?(days?|x)\b|\b(mon|tues|wednes|thurs|fri)days\b/;
const FULL_ONSITE_RE =
  /\b(5|five) (days?|x)\b|\bmonday (through|thru|to) friday\b|\b(fully|100|full time) (on ?site|in (the )?office|in person)\b|\b(on ?site|in (the )?office|in person) (full time|every ?day)\b/;

/** A yes/no question about coming to the office (hybrid or onsite); takes a normalized label. */
export function isOfficeAttendanceLabel(normalized: string): boolean {
  return OFFICE_PLACE_RE.test(normalized) && OFFICE_ASK_RE.test(normalized) && !NOT_OFFICE_RE.test(normalized);
}

const WORK_MODEL_RE = /\bwork(ing)? (model|arrangement|policy)\b|\b(under|with|to) (that|this) model\b/;
/** "Willing / able / comfortable ...": the candidate is asked to commit to something. */
const COMMITMENT_ASK_RE = /\b(are you|would you|will you|can you|do you|able|willing|open to|comfortable|commit\w*|okay with|ok with)\b/;
/** Asks about experience or for prose, not for a commitment. */
const NOT_COMMITMENT_RE = /\b(describe|tell us|why|experience|how (have|did|do) you)\b/;
const ATTENDANCE_TOPIC_RE = /\bhybrid\b|\bon ?site\b|\bin office\b|\bin person\b|\bcommut\w*\b|\b(from|in|into) (our |the |an |a )?([\p{L}\p{N}]+ ){0,3}offices?\b/u;

/** A willingness question about the office or a working model; takes a normalized label. */
export function isWorkModelQuestion(normalized: string): boolean {
  if (/\b(microsoft|ms) office\b/.test(normalized) || NOT_COMMITMENT_RE.test(normalized)) return false;
  return COMMITMENT_ASK_RE.test(normalized) && (WORK_MODEL_RE.test(normalized) || ATTENDANCE_TOPIC_RE.test(normalized));
}

/** A willingness-to-relocate question; takes a normalized label. */
export function isRelocationQuestion(normalized: string): boolean {
  return /\brelocat/.test(normalized) && !NOT_COMMITMENT_RE.test(normalized);
}

function officeAnswer(n: string, saved: CandidateAnswers["inOfficeOk"]): boolean | undefined {
  if (saved === undefined) return undefined;
  if (saved === "remote_only") return false;
  if (saved === "onsite_ok") return true;
  // Hybrid only: a five-day, or an onsite role with no hybrid wording, is the human's call.
  const fullTime = FULL_ONSITE_RE.test(n) || (/\bon ?site (role|position|job)\b/.test(n) && !HYBRID_CUE_RE.test(n));
  return fullTime ? undefined : true;
}

// ---------- current employee ----------

const COMPANY = "([A-Z0-9][\\w&.'’-]*(?: [A-Z0-9&][\\w&.'’-]*){0,3}?)";
const GROUP_TAIL = "(?: or (?:any (?:of )?)?(?:its|their|[A-Z][\\w&.'’-]*(?: [A-Z][\\w&.'’-]*){0,2}(?:['’]s)?) (?:subsidiar\\w+|affiliate\\w*)(?: or affiliate\\w*)?)?";
const END = "(?: ?\\([^)]*\\))? ?\\??\\s*\\*?$";
/** Whole-label wordings only: anything more in the question leaves it to the user. */
const CURRENT_EMPLOYEE_RES: readonly RegExp[] = [
  `^[Aa]re you (?:currently (?:an? )?|an? current )${COMPANY} [Ee]mployee${END}`,
  `^[Aa]re you (?:currently an? |an? current )[Ee]mployee (?:with|of|at) ${COMPANY}${GROUP_TAIL}${END}`,
  `^(?:[Aa]re you currently employed (?:by|at|with)|[Dd]o you currently work (?:for|at)) ${COMPANY}${GROUP_TAIL}${END}`,
].map((p) => new RegExp(p, "u"));
const NOT_A_COMPANY_RE = /\b(government|federal|state|public|military|contract\w*|contingent|full|part|time|temporary|seasonal|intern\w*|vendor|union|student|this|our|the|us|any|an?)\b/i;

/** The employer a "are you currently an X employee?" question names, or null when it is not clearly that question. */
export function currentEmployeeCompany(label: string): string | null {
  const text = label.replace(/\s+/g, " ").trim();
  for (const re of CURRENT_EMPLOYEE_RES) {
    const name = re.exec(text)?.[1]?.replace(/[.'’]+$/, "");
    if (name) return NOT_A_COMPANY_RE.test(name) ? null : name;
  }
  return null;
}

const CURRENT_EMPLOYEE_ASK_RE = /\b(are you (currently |an? current )|do you currently work )/;

/** Any wording of "do you work there now?": only the rule above or the user answers it. Normalized label. */
export function isCurrentEmployeeQuestion(normalized: string): boolean {
  return CURRENT_EMPLOYEE_ASK_RE.test(normalized) && /\b(employee|employed|work (for|at))\b/.test(normalized);
}

/** "Have you applied here before?": nothing we hold can tell. Normalized label. */
export function isPreviouslyAppliedQuestion(normalized: string): boolean {
  return /\b(have|did) you (ever |previously |already )*(applied|apply|submitted an application)\b/.test(normalized);
}

/** Could any of these employers be the one named? A blank key is a company we cannot name: it may be. */
function mayBeEmployer(named: string, employers: readonly string[], label: string): boolean {
  const wanted = companyKey(named);
  // Not companyKey: it would drop "(outside of Twitch)".
  const compactLabel = normalizeLabel(label).replace(/ /g, "");
  return employers.some((e) => {
    const key = companyKey(e);
    return wanted === "" || key === "" || key.startsWith(wanted) || wanted.startsWith(key) || compactLabel.includes(key);
  });
}

/** "No" only when no current or most recent employer could be the one named; otherwise unknown. */
function currentEmployeeAnswer(label: string, a: CandidateAnswers): boolean | undefined {
  const named = currentEmployeeCompany(label);
  const employers = [a.currentCompany, ...(a.history?.work ?? []).filter((w) => !w.endDate).map((w) => w.company)].filter((e): e is string => !!e);
  if (!named || employers.length === 0) return undefined;
  return mayBeEmployer(named, employers, label) ? undefined : false;
}

// ---------- worked there before ----------

const FORMER_OR_CURRENT = "(?:current(?:ly)?,? or (?:a )?(?:previous|former|past)|(?:previous|former|past),? or (?:a )?current)";
/** Whole-label wordings only, "us" and "here" meaning the company applied to. */
const CURRENT_OR_FORMER_RES: readonly RegExp[] = [
  `^[Aa]re you (?:an? )?${FORMER_OR_CURRENT} ${COMPANY} [Ee]mployee${END}`,
  `^[Aa]re you (?:an? )?${FORMER_OR_CURRENT} [Ee]mployee (?:with|of|at) ${COMPANY}${GROUP_TAIL}${END}`,
  `^[Aa]re you (?:an? )?(?:former|previous) (?![Gg]overnment|[Ff]ederal|[Mm]ilitary)${COMPANY} [Ee]mployee${END}`,
].map((p) => new RegExp(p, "u"));
const WORKED_BEFORE_RE = new RegExp(
  `^(?:[Hh]ave you (?:(?:ever|previously|formerly) )*(?:worked|been employed)|[Dd]id you (?:ever |previously )?work|[Ww]ere you (?:ever |previously )?employed)` +
    ` (?:(?:with|for|at|by) )?(?:(us|here)|${COMPANY}${GROUP_TAIL})(?: (?:before|previously|in the past))?${END}`,
  "u",
);

const plainQuestion = (label: string): string => label.replace(/\(\s*(required|optional)\s*\)/gi, " ").replace(/\u2731/g, " ").replace(/\s+/g, " ").trim();

/** "Are you a current or previous X employee?": X, or null when the wording is not clearly that. */
export function currentOrFormerCompany(label: string): string | null {
  const text = plainQuestion(label);
  for (const re of CURRENT_OR_FORMER_RES) {
    const name = re.exec(text)?.[1]?.replace(/[.'’]+$/, "");
    if (name) return NOT_A_COMPANY_RE.test(name) ? null : name;
  }
  return null;
}

/** Whom "have you worked at/with ... before?" asks about: a name, "us" (the company applied to), or null. */
function workedBeforeCompany(label: string): string | null {
  const m = WORKED_BEFORE_RE.exec(plainQuestion(label));
  if (!m) return null;
  if (m[1]) return "us";
  const name = m[2]?.replace(/[.'’]+$/, "");
  return name && !NOT_A_COMPANY_RE.test(name) ? name : null;
}

/** "Have you worked with X before?" where X is not the company applied to: a tool, a field or another firm. */
function workedWithSomethingElse(label: string, a: CandidateAnswers): boolean {
  const named = workedBeforeCompany(label);
  if (named === null || named === "us" || !/\bworked with\b/i.test(plainQuestion(label))) return false;
  const [asked, employer] = [companyKey(named), companyKey(a.employerName ?? "")];
  return asked === "" || employer === "" || !(asked.startsWith(employer) || employer.startsWith(asked));
}

/** Whether any saved job could be at `named`; undefined when that cannot be told. */
function workedThere(named: string | null, label: string, a: CandidateAnswers): boolean | undefined {
  const company = named === "us" ? a.employerName : named;
  const employers = [a.currentCompany, ...(a.history?.work ?? []).map((w) => w.company)].filter((e): e is string => !!e);
  if (!company || companyKey(company) === "" || (a.history?.work.length ?? 0) === 0) return undefined;
  return mayBeEmployer(company, employers, label);
}

// ---------- graduation date confirmation ----------

const GRADUATION_RE = /\bgraduat(ion|ing|ed|e(?! (degree|program|school|student|level|studies)))\b/;
const CONFIRM_QUESTION_RE = /\bconfirm\b|^(will|do|are|is|can|have|did) /;
/** Ranges, bounds, months and negations are not a plain list of terms; other consents must not ride along. */
const GRADUATION_UNCLEAR_RE =
  /\b(between|through|thru|until|to|from|before|after|by|later|earlier|sooner|within|not|winter|january|february|march|april|may|june|july|august|september|october|november|december|agree|acknowledge|consent|certify|arbitration|background|terms of|privacy)\b/;
const TERM_GROUP_RE = /\b((?:(?:fall|spring|summer)\s*(?:\/|,|\bor\b|\band\b)?\s*)+)(?:of\s+)?(20\d{2})\b/g;
const YEAR_RE = /\b20\d{2}\b/g;

const CONFIRM_YES_RE = /^(yes )?i (hereby )?confirm\b/;
const CONFIRM_NO_RE = /^(no )?i (can ?not|do not|don t|am unable to) confirm\b/;

/** Whether the graduation term of `end` ('YYYY-MM') is listed in the label; undefined when that cannot be told. */
function listsGraduationTerm(label: string, end: string): boolean | undefined {
  const m = /^(20\d{2})-(\d{2})/.exec(end);
  if (!m) return undefined;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return undefined;
  const year = m[1];
  const term = month >= 8 ? "fall" : month <= 5 ? "spring" : "summer";
  const lower = label.toLowerCase();
  const years: string[] = lower.match(YEAR_RE) ?? [];
  const groups = [...lower.matchAll(TERM_GROUP_RE)];
  if (groups.length === 0) return /\b(fall|spring|summer)\b/.test(lower) ? undefined : years.includes(year);
  // A year without a term beside termed ones is ambiguous.
  if (groups.length !== years.length) return undefined;
  return groups.some((g) => g[2] === year && g[1].includes(term));
}

/**
 * "I confirm that my graduation date will be either Fall 2026 or Spring 2027": Yes/No from the saved education end
 * date. Null when the field is not such a question (the normal rules apply).
 */
export function mapGraduationConfirmation(
  f: { label: string; kind: FieldKind | "checkboxes"; required: boolean; options?: string[] },
  end: string | undefined,
): MappingResult | null {
  const n = normalizeLabel(f.label);
  if (!GRADUATION_RE.test(n) || !CONFIRM_QUESTION_RE.test(n) || !/\b(20\d{2})\b/.test(n)) return null;
  const human: MappingResult = f.required ? { kind: "NEEDS_HUMAN", reason: "NO_ANSWER" } : { kind: "SKIP" };
  // "to" and "from" mark a range only between terms or years ("I need to confirm" is not one).
  const unclear = n.replace(/\b(to|from)\b(?! (fall|spring|summer|20\d{2}))/g, " ");
  if (GRADUATION_UNCLEAR_RE.test(unclear) || /\d\s*[-\u2013\u2014]\s*(fall|spring|summer|20\d)/i.test(f.label)) return human;
  const yes = end === undefined ? undefined : listsGraduationTerm(f.label, end);
  if (yes === undefined) return human;

  const options = f.options ?? [];
  const pick = (): string | null =>
    matchYesNoOption(options, yes) ?? uniqueOrNull(options.filter((o) => (yes ? CONFIRM_YES_RE : CONFIRM_NO_RE).test(normalizeLabel(o))));
  switch (f.kind) {
    case "checkbox":
      // Ticking is agreeing; a "No" leaves the box for the human.
      return yes ? { kind: "VALUE", value: true } : human;
    case "checkboxes": {
      const o = pick();
      return o === null ? human : { kind: "VALUE", value: [o] };
    }
    case "select":
    case "radio": {
      const o = pick();
      return o === null ? human : { kind: "VALUE", value: o };
    }
    case "combobox":
      return {
        kind: "VALUE",
        value: yes ? "Yes" : "No",
        alt: yes ? ["I confirm", "Yes, I confirm"] : ["I do not confirm", "I cannot confirm"],
      };
    default:
      return human;
  }
}

// ---------- graduation date ----------

const DATE_PART_RE = /\s*\(\s*(day|month|year)\s*\)\s*\*?\s*$/i;
const GRADUATION_ASK_RE: readonly RegExp[] = [
  /^when (do|will|did) you (expect to |plan to )?graduat(e|ed)( or when did you graduate)?( (please )?(provide |include |enter )?(the )?month and year)?$/,
  /^(please (provide|indicate|enter|list|select) )?(your |the )?(most recent |latest )?(or )?((expected|anticipated) )?graduation (date|month and year|month year)( (month and year|mm yyyy))?$/,
  /^(what is )?(your )?(expected |anticipated )?(month and year of graduation|graduation date month and year)$/,
  /^((please )?confirm |when is |what is )?(your |the )?((expected|anticipated|estimated) )?graduation date( from (your|the) (major|program|university|college|school|degree))?( (month and year|mm yyyy))?$/,
];

/** "When do you graduate? Month and year": the whole question, not a confirmation or a range. */
export function isGraduationDateLabel(label: string): boolean {
  const n = normalizeLabel(label.replace(DATE_PART_RE, ""));
  if (GRADUATION_ASK_RE.some((re) => re.test(n))) return true;
  // One part of a day/month/year triple: the base label may carry instructions.
  return (
    DATE_PART_RE.test(label) &&
    /\bgraduat(ion|ed|e)\b/.test(n) &&
    /\b(date|year|month)\b/.test(n) &&
    !/\b(high school|start\w*|enrol\w*|confirm\w*|between)\b/.test(n)
  );
}

/** A day is only ever the one the label itself says to use when the day is unknown. */
function instructedDay(label: string): number | null {
  const m = /\b(?:do not|don['\u2019]?t) know\b.{0,120}?\b(?:use|select|enter|choose|put|pick)\b(?: the)? (1st|first|15th|fifteenth|last)\b/i.exec(label);
  const word = m?.[1]?.toLowerCase();
  return word === "1st" || word === "first" ? 1 : word === "15th" || word === "fifteenth" ? 15 : word === "last" ? -1 : null;
}

function graduationAnswer(f: FieldDescriptor, a: CandidateAnswers): RuleAnswer {
  const m = /^(\d{4})-(\d{2})/.exec(a.educationEnd ?? "");
  const year = m?.[1];
  const number = Number(m?.[2]);
  const month = MONTHS[number - 1];
  if (!year || !month) return undefined;
  const part = DATE_PART_RE.exec(f.label)?.[1]?.toLowerCase();
  if (part === "year") return { text: year };
  if (part === "month") return { text: month, alt: [month.slice(0, 3), String(number).padStart(2, "0"), String(number)] };
  if (part === "day") {
    const rule = instructedDay(f.label);
    if (rule === null) return undefined;
    const day = rule === -1 ? new Date(Date.UTC(Number(year), number, 0)).getUTCDate() : rule;
    return { text: String(day), alt: [String(day).padStart(2, "0")] };
  }
  // The box says how to write it.
  if (TEXT_KINDS.has(f.kind) && /\bmm\s*\/\s*yyyy\b/i.test(`${f.label} ${f.placeholder ?? ""}`)) return { text: `${String(number).padStart(2, "0")}/${year}` };
  const choice = f.kind === "select" || f.kind === "radio" || f.kind === "combobox";
  return { text: `${month} ${year}`, ...(choice ? { choose: "graduation" as const } : { alt: [`${month.slice(0, 3)} ${year}`] }) };
}

const MONTH_NAMES_RE = "january|february|march|april|may|june|july|august|september|october|november|december";
const ENROLLED_AFTER_RE = new RegExp(
  `^will you (?:still )?(?:be )?(?:still )?(?:in school|enrolled(?: in school| at a (?:college|university))?|a (?:full time )?student) after (${MONTH_NAMES_RE}) (?:\\d{1,2}(?:st|nd|rd|th)? )?(\\d{4})$`,
);

/** "Will you still be in school after January 31, 2027?", from the latest education end. Its own month is the user's. */
function enrolledAfter(n: string, a: CandidateAnswers): boolean | undefined {
  const asked = ENROLLED_AFTER_RE.exec(n);
  const end = /^(\d{4})-(\d{2})/.exec(a.educationEnd ?? "");
  if (!asked || !end) return undefined;
  const cutoff = Number(asked[2]) * 12 + MONTH_NAMES_RE.split("|").indexOf(asked[1]!);
  const finishes = Number(end[1]) * 12 + Number(end[2]) - 1;
  return finishes === cutoff ? undefined : finishes > cutoff;
}

// ---------- city and country, education requirement ----------

const CITY_COUNTRY_RE =
  /^(please )?((provide|enter|list|share|include) )?(your )?(current )?city (state( province)?( region)? )?(and )?country( of residence)?( (please )?include (your )?state( province)?( region)? (where|if) applicable)?$/;
const EDUCATION_REQUIREMENT_RE = /\b(meet|satisfy|possess|have)\b.*\b(minimum|basic|required) (education(al)?|degree) (requirements?|qualifications?)\b/;
/** Asks only whether the candidate has at least a high school diploma or GED: nothing else in the same question. */
function isHighSchoolMinimum(n: string): boolean {
  return (
    /\b(ged|high school diploma)\b/.test(n) &&
    /\b(do you (meet|have|possess)|have you (obtained|earned|completed|received))\b/.test(n) &&
    !/\b(not|bachelor|associate|master|degree|experience|years?|certifi\w*|licen[sc]e|clearance)\b/.test(n)
  );
}
const LEVEL_ORDER = ["high_school", "associate", "bachelor", "master", "doctorate"] as const;

/** A dated school entry's place in LEVEL_ORDER; -1 when its degree cannot be read. */
function entryLevel(degree: string): number {
  const level = schoolLevel(degree);
  return level ? LEVEL_ORDER.indexOf(level === "school" ? "high_school" : level) : -1;
}

/** The school entry still running (lowest level first): its end month is not over yet. */
function unfinishedSchool(a: CandidateAnswers, now: Date): { level: number; endDate: string } | undefined {
  return (a.history?.education ?? [])
    .flatMap((e) => (e.degree && e.endDate && !isCompleted(e.endDate, now) && entryLevel(e.degree) >= 0 ? [{ level: entryLevel(e.degree), endDate: e.endDate }] : []))
    .sort((x, y) => x.level - y.level)[0];
}

/** Why a "completed" question was left to the user: the profile's degree is not over yet. */
export function unfinishedNote(label: string, a: CandidateAnswers, now: Date): string | null {
  if (!isHighestEducationLabel(label) || !asksCompleted(label)) return null;
  const open = unfinishedSchool(a, now);
  return open ? expectedText(open.endDate).replace(/^expected /, "Your profile says you finish in ") : null;
}

const datedLevel = (a: CandidateAnswers, now: Date): number =>
  Math.max(-1, ...(a.history?.education ?? []).map((e) => (e.degree && e.endDate && isCompleted(e.endDate, now) ? entryLevel(e.degree) : -1)));

/**
 * A level saved as completed on /setup that a dated, unfinished degree contradicts is not used: a degree is finished only
 * once its end month is over.
 */
function withoutUnfinished(a: CandidateAnswers, now: Date): CandidateAnswers {
  const saved = a.setup?.highestCompletedEducation;
  const open = saved ? unfinishedSchool(a, now) : undefined;
  if (!a.setup || !saved || !open) return a;
  const at = LEVEL_ORDER.indexOf(saved);
  if (at < open.level || datedLevel(a, now) >= at) return a;
  return { ...a, setup: { ...a.setup, highestCompletedEducation: null } };
}

/** The highest level actually finished: saved on /setup, else from dated degrees that have ended. */
function completedLevel(a: CandidateAnswers, now: Date): number {
  const saved = withoutUnfinished(a, now).setup?.highestCompletedEducation;
  return saved ? LEVEL_ORDER.indexOf(saved) : datedLevel(a, now);
}

// ---------- rules ----------

type RuleAnswer =
  | { text: string; alt?: string[]; hints?: string[]; match?: ComboboxMatch; suggest?: string[]; choose?: SavedChoiceKind; pick?: PickSpec; several?: string[]; school?: boolean; flag?: "check"; checkIf?: string[] }
  | { yesNo: boolean }
  /** The list is known and nothing in it is safely the saved answer: nothing is tried. */
  | { none: true }
  | undefined;
interface Rule {
  name: string;
  test: (n: string, f: FieldDescriptor) => boolean;
  answer: (n: string, f: FieldDescriptor, a: CandidateAnswers, now: Date) => RuleAnswer;
}

const TEXT_KINDS: ReadonlySet<FieldKind> = new Set(["text", "textarea", "email", "tel", "url"]);
const EEO_RE =
  /\b(gender|gender identity|race|racial|ethnic\w*|hispanic|latino|latina|latinx|veteran|disabilit\w*|sexual orientation|transgender|demographic|self identif\w*|protected class)\b/;
/** "Are you over the age of 18?" counts, with "you" before the age so another person's age never does. */
const AGE_RE =
  /\b(18|eighteen)\b.*\b(years?|age|older)\b|\bat least 18\b|\blegal age\b|\byou\b.*\b(age of (18|eighteen)\b|(over|above) (18|eighteen)( years( of age| old)?)?$)/;
/** Reversed ("under 18"), about something else (experience) or bundled with work authorization: the human answers. */
const NOT_AGE_RE = /\b(under|younger|below|less than|not|experience|authori[sz]ed|eligible to work|sponsor\w*|visa)\b/;
const GPA_LABEL_RE = /\bgpa\b|grade point average|\boverall average grade\b/;
/** Still another GPA even when the latest education is named. */
const NOT_LATEST_GPA_RE = /\b(high school|major|at least|minimum|above|below)\b/;
/** A different GPA than the cumulative college one, or a threshold to judge. */
const NOT_GPA_RE = /\b(high school|major|graduate|masters?|doctora\w*|ph ?d|at least|minimum|above|below|higher|scale of your)\b/;
const CODING_LANGUAGE_RE = /preferred (coding|programming) language|language (do|would) you (prefer|like) to (code|use)|coding language/;
const NOT_CODING_CHOICE_RE = /\b(speak|spoken|communicat\w*|sign|years?|how many|why|describe|explain)\b/;
/** A choice field is judged by its first question: instructions after it do not change what is being picked. */
function isCodingLanguageChoice(n: string, f: { label: string; kind: FieldKind }): boolean {
  const first = f.kind === "select" || f.kind === "radio" || f.kind === "combobox" ? /^[^?]*\?/.exec(f.label)?.[0] : undefined;
  const asked = first ? normalizeLabel(first) : n;
  return CODING_LANGUAGE_RE.test(asked) && !NOT_CODING_CHOICE_RE.test(asked);
}

/** Any "which programming language do you prefer?" wording: the saved answer or the user, never the model. */
export const isCodingLanguagePreference = (label: string): boolean => CODING_LANGUAGE_RE.test(normalizeLabel(label));

/** "Have you ever worked with React / in a lab / on a team?": what they have done, never where they were employed. */
const WORKED_ON_RE = /\bworked (?:\w+ly )?(?:with|in|on|using|remotely|across|alongside|under)\b(?! (?:us|our|this|any|the (?:company|organi[sz]ation|firm))\b)/;
const PREVIOUSLY_EMPLOYED_RE = /(previously|ever|formerly) (been )?(employed|worked)|worked (here|for|at) (.* )?before|former employee/;
const US_RE = /\b(united states|u s a|u s|usa|us)\b/;

/** "When can you start?" in its usual wordings; takes a normalized label. */
export function isStartDateLabel(normalized: string): boolean {
  return /\bearliest start\b|\bstart date\b|\bavailab\w* to (start|begin)\b|\bwhen can you start\b|\bavailability\b|\bwhen (can|are|would|could|will) you (be )?((able|available) to )?(start|begin)\b|\bwhen (can|are) you (be )?available\b|\bdate (you are )?available\b|\bhow (soon|quickly) (can|could|would|will) you (be (able|available) to )?(start|begin|join)\b|\b(earliest|soonest) (date )?(that )?you (can|could|would be able to|are able to) (start|begin|join)\b|\bwhen (would|do|are|will) you (be )?(hoping|hope|plan|planning|like|looking|expecting|expect|want|prefer) to (start|begin)\b/.test(normalized)
    && !/\binterview\w*\b/.test(normalized)
    && !/^(education )?start date (month|year)$/.test(normalized);
}

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

/** The Nth saved office or engineering interest; multi-selects without an ordinal take every match. */
function rankedAnswer(n: string, f: FieldDescriptor, a: CandidateAnswers): RuleAnswer {
  const q = classifyRanked(n);
  if (!q) return undefined;
  const saved = (q.topic === "location" ? a.locationPreferences : a.engineeringInterests) ?? [];
  const openToAny = q.topic === "location" && a.openToAnyLocation === true;
  const first = saved[0];
  if (TEXT_KINDS.has(f.kind)) {
    const value = q.ordinal === null ? saved.join(", ") : saved[q.ordinal - 1];
    return value ? { text: value } : undefined;
  }
  if (first === undefined && !openToAny) return undefined;
  if (f.multi && q.ordinal === null) return saved.length > 0 ? { text: saved.join(", "), several: saved } : undefined;
  const ordinal = q.ordinal ?? 1;
  const pick: PickSpec =
    q.topic === "engineering"
      ? { kind: "engineering", ordinal, saved }
      : q.ordinal === null
        ? { kind: "office", saved, openToAny }
        : { kind: "location", ordinal, saved, openToAny };
  return { text: saved[ordinal - 1] ?? first ?? "Any location", pick };
}

/** A checkbox group of offices or engineering interests: every matching box. Null when the label is neither. */
/** A clearance list of tick boxes with none saved: exactly its one "None" box. */
function mapClearanceBoxes(f: { label: string; required: boolean; options?: string[] }, a: CandidateAnswers): MappingResult | null {
  if (a.clearanceLevel !== "none" || classifySetupQuestion(f.label, a)?.id !== "clearance") return null;
  const at = chooseSavedOption("noClearance", f.options ?? [], "");
  if (at !== null) return { kind: "VALUE", value: [f.options![at]!] };
  return f.required ? { kind: "NEEDS_HUMAN", reason: "NO_MATCHING_OPTION" } : { kind: "SKIP" };
}

export function mapRankedCheckboxes(f: { label: string; required: boolean; options?: string[] }, a: CandidateAnswers): MappingResult | null {
  const clearance = mapClearanceBoxes(f, a);
  if (clearance) return clearance;
  const q = classifyRanked(normalizeLabel(f.label));
  if (!q) return null;
  const options = f.options ?? [];
  // "Every place you would accept" takes all of them from someone open to any, but never one abroad.
  const everywhere = q.open === true && a.openToAnyLocation === true && a.willingToRelocate !== false;
  const all =
    q.topic === "engineering"
      ? allInterestOptions(options, a.engineeringInterests ?? [])
      : rankLocationOptions(options, a.locationPreferences ?? [], everywhere).flatMap((i) => options[i] ?? []).filter((o) => !everywhere || (!coversAbroad(o) && !namesAbroad(o)));
  const limit = choiceLimit(f.label);
  // Over the limit, the best-liked first.
  const hits = all.length <= limit ? all : q.topic === "engineering" ? rankInterestOptions(options, a.engineeringInterests ?? []).flatMap((i) => options[i] ?? []).slice(0, limit) : all.slice(0, limit);
  if (hits.length > 0) return { kind: "VALUE", value: hits };
  return f.required ? { kind: "NEEDS_HUMAN", reason: "NO_MATCHING_OPTION" } : { kind: "SKIP" };
}

/** True for a "first/second/third preference" question: only the saved ranking answers it. */
export function isRankedPreferenceLabel(label: string): boolean {
  const q = classifyRanked(normalizeLabel(label));
  return q !== null && q.ordinal !== null;
}

/** True for any question choosing among offices: only the saved locations answer it. */
export function isOfficeChoiceLabel(label: string): boolean {
  return classifyRanked(normalizeLabel(label))?.topic === "location";
}

/** True when the label asks about an offer or recruiting-process deadline. */
export function isDeadlineQuestion(label: string): boolean {
  return isOfferDeadlineLabel(normalizeLabel(label));
}

/** Names another country. "Georgia" is the state unless something else says so. */
const namesAbroad = (label: string): boolean => countriesNamed(label).some((c) => c !== "United States" && !findRegion(c));

const text = (v: string | undefined): RuleAnswer => (v ? { text: v } : undefined);
const yesNo = (v: boolean | undefined): RuleAnswer => (v === undefined ? undefined : { yesNo: v });

function countryCandidates(country: string): string[] {
  const n = normalizeLabel(country);
  if (["us", "usa", "u s", "u s a", "united states", "united states of america"].includes(n)) {
    return ["United States", "United States of America", "USA", "US", "U.S."];
  }
  return [country];
}

/** "City, State name" (a saved code such as NC is expanded); just the city when there is no region. */
function cityQuery(city: string, region: string | undefined): string {
  if (!region) return city;
  return `${city}, ${findRegion(region)?.name ?? region}`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const EDU_DATE_RE = /^(start|end) date (month|year)$/;

/** Maps an EEO question onto the consented answers. Without them (or for a question they do not cover) it is never answered. */
function mapEeo(field: FieldDescriptor, eeo: EeoAnswers | null | undefined): MappingResult {
  if (!eeo || field.kind === "text" || field.kind === "textarea" || field.kind === "email" || field.kind === "tel" || field.kind === "url") {
    return unanswered(field, "EEO");
  }
  const plan = planEeo(field.label, eeo);
  if (plan.kind === "LEAVE") return unanswered(field, "EEO");
  if (field.kind === "combobox") return { kind: "EEO_PICKS", picks: plan.picks, declineIfNone: plan.declineIfNone };
  if ((field.kind === "select" || field.kind === "radio") && field.options && field.options.length > 0) {
    const chosen = mapEeoOptions(field.label, eeo, field.options);
    return chosen && chosen[0] !== undefined ? { kind: "VALUE", value: chosen[0] } : unanswered(field, "NO_MATCHING_OPTION");
  }
  return unanswered(field, "EEO");
}

const DEGREE_ABBREVIATIONS: readonly (readonly [RegExp, string])[] = [
  [/^(mba|m b a)\b/, "Master of Business Administration"],
  [/^(b s|bs|bsc|b sc)\b/, "Bachelor of Science"],
  [/^(b a|ba)\b/, "Bachelor of Arts"],
  [/^(m s|ms|msc|m sc)\b/, "Master of Science"],
  [/^(m a|ma)\b/, "Master of Arts"],
  [/^(a a s|aas)\b/, "Associate of Applied Science"],
  [/^(a a|aa)\b/, "Associate of Arts"],
  [/^(a s|as)\b/, "Associate of Science"],
  [/\b(phd|ph d)\b/, "Doctor of Philosophy"],
];
const DEGREE_OF_RE = /\b(bachelor|master|associate|doctor)(?: s)?(?: degree)? of (applied science|fine arts|business administration|science|arts|philosophy|engineering|education)\b/;

/** Which degree the words name ("B.S. in Computer Science" -> "Bachelor of Science"); undefined when only a level. */
export function degreeName(text: string): string | undefined {
  const n = normalizeLabel(text);
  const spelled = DEGREE_OF_RE.exec(n);
  if (spelled) return `${spelled[1]} of ${spelled[2]}`.replace(/\b(?!of\b)\w/g, (c) => c.toUpperCase());
  return DEGREE_ABBREVIATIONS.find(([re]) => re.test(n))?.[1];
}

/** What to try in a list not yet read: the level, the degree's own name, then wordings that cannot name another degree. */
export function degreeCandidates(degree: string): string[] | undefined {
  const hints = degreeHints(degree);
  if (!hints) return undefined;
  const name = degreeName(degree);
  if (!name) return hints;
  const [level = name, ...rest] = hints;
  return [...new Set([level, name, ...rest.filter((h) => !/^(bachelor|master|associate)$/i.test(h))])];
}

/** Option texts to try for a degree, most specific first. Undefined when the degree is not recognized. */
export function degreeHints(degree: string): string[] | undefined {
  const n = normalizeLabel(degree);
  if (/\b(phd|ph d|doctor\w*)\b/.test(n)) return ["Doctor of Philosophy (Ph.D.)", "Doctor of Philosophy (Ph.D)", "Doctorate", "Ph.D"];
  // "BS in Business Administration" is a bachelor's, not an MBA.
  if (/^(mba|m b a)\b|\bbusiness administration\b/.test(n) && !/\b(bachelor\w*|associate\w*)\b|^(b s|bs|b a|ba|bsc|b sc|a s|as|a a|aa)\b/.test(n)) return ["Master of Business Administration (M.B.A.)", "Master's Degree", "Masters", "Master"];
  if (/\bmaster\w*\b/.test(n) || /^(m s|ms|m a|ma|mba|m b a|msc|m sc)\b/.test(n)) return ["Master's Degree", "Masters", "Master"];
  if (/\bbachelor\w*\b/.test(n) || /^(b s|bs|b a|ba|bsc|b sc)\b/.test(n)) return ["Bachelor's Degree", "Bachelors", "Bachelor"];
  if (/\bassociate\w*\b/.test(n) || /^(a s|as|a a|aa|aas|a a s)\b/.test(n)) return ["Associate's Degree", "Associate"];
  return undefined;
}


/** Option texts to try for a pronoun answer; the saved text first. Unrecognized text is only tried as typed. */
export function pronounCandidates(pronouns: string): string[] {
  const n = normalizeLabel(pronouns);
  const canon: string[] = /\bhe\b|\bhim\b/.test(n) ? ["He/Him", "He/Him/His", "He"]
    : /\bshe\b|\bher\b/.test(n) ? ["She/Her", "She/Her/Hers", "She"]
    : /\bthey\b|\bthem\b/.test(n) ? ["They/Them", "They/Them/Theirs", "They"]
    : [];
  const seen = new Set<string>();
  return [pronouns, ...canon].filter((c) => {
    const k = normalizeLabel(c);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Sponsorship needed "now or in the future": yes if either is yes; no only when nothing says yes and now is no. */
function combinedSponsorship(now: boolean | undefined, future: boolean | undefined): boolean | undefined {
  if (now === true || future === true) return true;
  return now === false ? false : undefined;
}

/** A suggestion box must show this very street in the candidate's own city; otherwise the typed text or the user. */
const addressAnswer = (line: string | undefined, f: FieldDescriptor, a: CandidateAnswers): RuleAnswer =>
  line ? { text: line, ...(f.kind === "combobox" && a.city ? { hints: [a.city] } : {}) } : undefined;

const withAlt = (candidates: string[], match?: ComboboxMatch): RuleAnswer =>
  candidates.length === 0 ? undefined : { text: candidates[0], alt: candidates.slice(1), ...(match ? { match } : {}) };

/** The saved yes/no for an attestation; a question covering you OR a relative is "No" only when both are saved as no. */
function attestation(topic: ComplianceTopic, a: CandidateAnswers): boolean | undefined {
  switch (topic) {
    case "anyGovernmentTie":
      if (a.governmentOfficial || a.relativeOfGovernmentOfficial) return true;
      return a.governmentOfficial === false && a.relativeOfGovernmentOfficial === false ? false : undefined;
    case "aiToolsUsage":
      return undefined;
    default:
      return a[topic];
  }
}

const LINK_WORDS_RE = /\b(github|portfolio|website|personal site)\b/;
const LINK_ASK_RE = /\b(link\w*|url|share|provide|include|add)\b/;
const PROSE_RE = /\b(describe|why|tell|explain|how|proud|walk)\b/;

const OWN_LINK_BOX_RE = /\bpassword\b|\bour\b|\bcompany\b/;

/**
 * The saved portfolio or website link. With "I don't have one" saved instead, a required plain text box gets "N/A",
 * marked to check; a link input stays the user's, and no link is ever made up.
 */
function ownSite(url: string | undefined, n: string, f: FieldDescriptor, a: CandidateAnswers): RuleAnswer {
  if (url) return text(url);
  const plainBox = (f.kind === "text" || f.kind === "textarea") && !/^\s*(https?:|www\.)/i.test(f.placeholder ?? "");
  // Only a box asking for the link itself: never prose, or a question about the employer's own site.
  const words = n.split(" ").length;
  const asksForLink = !PROSE_RE.test(n) && !OWN_LINK_BOX_RE.test(n) && (words <= 4 || (words <= 20 && LINK_ASK_RE.test(n)));
  return a.noPortfolio && f.required && plainBox && asksForLink ? { text: "N/A", flag: "check" } : undefined;
}

/**
 * "Do you have a portfolio or website?", whole label only: shaped like yes/no, but in a text box it asks for the link.
 * Anything added to it (a negation, an employer, a second question) does not match.
 */
const OWN_SITE_ASK_RE =
  /^do you (currently )?have (a |an )?(your own )?(personal |online |professional )?(portfolio|website|web site|personal site)( (or|and or|and) (a |an )?(personal |online )?(portfolio|website|web site|personal site|site))?( website| site)?( (that )?you (would like|d like|can|want) to share| to share)?( if (so|yes) (please )?(share|provide|include|add|list|enter) (it|the link|a link|the url|a url|your url|your link)( below| here)?)?$/;

const isYesNoPair = (f: FieldDescriptor): boolean =>
  f.options?.length
    ? f.options.length === 2 && matchYesNoOption(f.options, true) !== null && matchYesNoOption(f.options, false) !== null
    : f.kind === "yesno";

const isOwnSiteAsk = (n: string, f: FieldDescriptor): boolean =>
  OWN_SITE_ASK_RE.test(n) &&
  (f.kind === "text" || f.kind === "textarea" || ((f.kind === "radio" || f.kind === "select" || f.kind === "combobox" || f.kind === "yesno") && isYesNoPair(f)));

/** The link in a text box, Yes or No in a Yes/No choice; "No" for someone who saved that they have none. */
function ownSiteAsk(f: FieldDescriptor, a: CandidateAnswers): RuleAnswer {
  const url = a.portfolioUrl ?? a.websiteUrl;
  if (url) return text(f.kind === "text" || f.kind === "textarea" ? url : "Yes");
  return a.noPortfolio ? text("No") : undefined;
}

const isGpaQuestion = (n: string): boolean => {
  if (!GPA_LABEL_RE.test(n)) return false;
  // "your last higher education degree (bachelor's or master's)" asks about the latest education, which is what is saved.
  const latest = /\b(last|latest|most recent|highest)\b/.test(n);
  const rest = n.replace(/\bhigher education\b/g, "");
  return !(latest ? NOT_LATEST_GPA_RE : NOT_GPA_RE).test(rest);
};

/** The degree level a school entry is, for GPA questions that name one; undefined = can't tell. */
function schoolLevel(degree: string): "school" | "associate" | "bachelor" | "master" | "doctorate" | undefined {
  if (/\b(high school|secondary|ged)\b/i.test(degree)) return "school";
  const first = degreeHints(degree)?.[0];
  if (!first) return undefined;
  return first.startsWith("Doctor") ? "doctorate" : first.startsWith("Master") ? "master" : first.startsWith("Bachelor") ? "bachelor" : "associate";
}

/** "GPA (Graduate)", "Doctorate GPA": the higher levels the question is about, else undefined. */
function higherGpaLevels(n: string): ReadonlyArray<"master" | "doctorate"> | undefined {
  if (!GPA_LABEL_RE.test(n) || /\b(undergraduate|bachelor\w*|college|high school|major|at least|minimum|above|below|higher|latest|last|recent|highest)\b/.test(n)) return undefined;
  const doctorate = /\b(doctora\w*|ph ?d)\b/.test(n);
  const master = /\bmaster(s| s)?\b/.test(n);
  if (/\bgraduate\b/.test(n) || (doctorate && master)) return ["master", "doctorate"];
  return doctorate ? ["doctorate"] : master ? ["master"] : undefined;
}

/** No school of that level on the profile: the list's "Not applicable" is the answer. Every entry must be readable. */
function noHigherGpa(n: string, a: CandidateAnswers): RuleAnswer {
  const levels = higherGpaLevels(n);
  const mine = (a.history?.education ?? []).map((e) => schoolLevel(e.degree ?? ""));
  if (!levels || mine.length === 0 || mine.some((l) => l === undefined || (levels as readonly string[]).includes(l))) return undefined;
  return { text: "Not applicable", choose: "gpaNone" };
}

/** "Undergraduate GPA" is the bachelor's entry's, whatever came after it. */
function gpaFor(n: string, a: CandidateAnswers): string | undefined {
  if (!/\bundergraduate\b/.test(n) || !a.history) return a.gpa;
  const gpa = a.history.education.find((e) => schoolLevel(e.degree ?? "") === "bachelor")?.gpa;
  return gpa ? (normalizeGpa(gpa) ?? undefined) : undefined;
}

/** A link or a GPA asked for in a big box is still one short fact, not an essay. */
export function isShortFactLabel(label: string): boolean {
  const n = normalizeLabel(label);
  if (REFERRER_NAME_RE.test(n)) return true;
  if (PROSE_RE.test(n)) return false;
  return isGpaQuestion(n) || (LINK_WORDS_RE.test(n) && LINK_ASK_RE.test(n) && n.split(" ").length <= 20);
}

const EMPLOYEE_REFERRAL_RE = /\bemployee\b.*\b(tell|told|refer(red)?)\b.*\b(you|this (position|role|job|opening|opportunity))\b|\b(were you|have you been) referred\b.*\bemployee\b|^(were you|have you been) referred( (to|for) (this|the|our|us) ?(position|role|job|opening|opportunity|company|vacancy)?)?( by (anyone|someone|a friend( or .*)?))?$/;
/** "If referred by a current employee, who referred you?": a name, wanted only of those who were. */
const REFERRER_NAME_RE = /^if (you (were|have been|are) |you were )?referred\b.*\b(who (referred|recommended)|names?)\b/;
const notReferred = (a: CandidateAnswers): boolean => a.referralSource !== undefined && !/refer|employee|friend/i.test(a.referralSource);
export const isEmployeeReferralQuestion = (label: string): boolean => EMPLOYEE_REFERRAL_RE.test(normalizeLabel(label));

/** A finished level in the words a list may use. */
function levelAnswer(level: (typeof LEVEL_ORDER)[number]): RuleAnswer {
  const names: Record<typeof level, string[]> = {
    high_school: ["High School", "High School Diploma", "High school diploma or equivalent", "High School or equivalent"],
    associate: ["Associate's Degree", "Associate"],
    bachelor: ["Bachelor's Degree", "Bachelors", "Bachelor"],
    master: ["Master's Degree", "Masters", "Master"],
    doctorate: ["Doctorate", "PhD", "Doctor of Philosophy (Ph.D.)"],
  };
  return { text: names[level][0] ?? "", alt: names[level].slice(1), match: "contains" };
}

/** Writes a /setup answer into this field: options are matched exactly, never loosely. */
function resolveSetup(f: FieldDescriptor, ans: SetupAnswer): MappingResult {
  if ("yesNo" in ans) return resolveAnswer(f, ans);
  const options = f.options ?? [];
  if ("travel" in ans) {
    const { percent, yes } = ans.travel;
    const pick = { kind: "travel" as const, percent, ...(yes === undefined ? {} : { yes }) };
    const text = ans.exact?.[0] ?? (yes === undefined ? `${percent}%` : yes ? "Yes" : "No");
    if (f.kind === "select" || f.kind === "radio") return resolveAnswer(f, { text, pick });
    if (f.kind === "combobox") return resolveAnswer(f, { text, pick });
    // A text box takes the figure when asked for it, else a plain yes or no that is honest.
    return ans.exact || yes !== undefined ? resolveAnswer(f, { text }) : unanswered(f, "NO_ANSWER");
  }
  if ("rating" in ans) {
    // A box says nothing about its scale: only a wording that does is answered there.
    if (TEXT_KINDS.has(f.kind) && !ans.scale) return unanswered(f, "NO_ANSWER");
    return resolveAnswer(f, { text: String(ans.rating), pick: { kind: "rating", level: ans.rating } });
  }
  if ("years" in ans) {
    if (f.kind === "select" || f.kind === "radio") {
      const hit = ans.option(options);
      return hit === null ? unanswered(f, "NO_MATCHING_OPTION") : { kind: "VALUE", value: hit };
    }
    return resolveAnswer(f, { text: ans.text, ...(f.kind === "combobox" ? { choose: "years" as const } : {}) });
  }
  const [first, ...alt] = ans.exact;
  if (first === undefined) return unanswered(f, "NO_ANSWER");
  if (f.kind === "select" || f.kind === "radio") {
    const hit = ans.exact.map(normalizeLabel).flatMap((w) => options.filter((o) => normalizeLabel(o) === w))[0];
    return hit === undefined ? unanswered(f, "NO_MATCHING_OPTION") : { kind: "VALUE", value: hit };
  }
  return resolveAnswer(f, { text: first, alt });
}

/** A status list naming citizens: the one citizen option for a saved citizen, else the user's. Null = not such a list. */
function mapWorkStatus(f: FieldDescriptor, n: string, a: CandidateAnswers): MappingResult | null {
  // A menu not yet opened offers no list: it is opened by the caller, never guessed at.
  if (!f.options) {
    // A menu not yet opened: its list is read on the page and only the citizen option is picked.
    return f.kind === "combobox" && a.usCitizen === true ? { kind: "VALUE", value: "U.S. Citizen", choose: "citizenStatus" } : unanswered(f, "NO_ANSWER");
  }
  const options = f.options.map(normalizeLabel);
  const any = anyEmployerOption(options);
  if (any !== null && a.authorizedToWorkInUS === true && a.requiresSponsorship === false && a.requiresSponsorshipFuture === false && countriesNamed(f.label).every((c) => c === "United States")) {
    return { kind: "VALUE", value: f.options[any]! };
  }
  if (!isWorkStatusQuestion(n, options)) return null;
  const at = a.usCitizen === true && !countriesNamed(f.label).some((c) => c !== "United States") ? citizenOption(options) : null;
  return at === null ? unanswered(f, "NO_ANSWER") : { kind: "VALUE", value: f.options[at]! };
}

const LIVES_NEAR_RE = /^(do|are) you (currently )?(live|reside|living|residing|based|located) within (a )?(reasonable )?(commuting|commutable|driving) distance\b/i;
const CITY_STATE_RE = /\b[A-Z][\p{L}.'-]+(?: [A-Z][\p{L}.'-]+){0,2}, ?([A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?)\b/gu;

/**
 * "Do you live within commuting distance of Chicago, IL?", for someone whose home is known. Only "No", and only when
 * the place is in a state that is neither theirs nor next to it: anything nearer is theirs to judge.
 */
function livesTooFar(label: string, a: CandidateAnswers): boolean {
  const home = usStateCode(a.residenceState ?? a.region ?? "");
  const places = [...plainQuestion(label).matchAll(CITY_STATE_RE)].map((m) => usStateCode(m[1] ?? ""));
  return home !== null && places.length > 0 && places.every((p) => p !== null && p !== home && !areNeighbours(p, home));
}

/** "Can you currently commute to our office in <somewhere else>?": about where the candidate is now, so theirs. */
export function isCommuteElsewhere(label: string, city: string | undefined): boolean {
  const n = normalizeLabel(label);
  if (!/\bcommut\w*\b/.test(n) || !/\b(currently|today|now)\b/.test(n) || /\brelocat/.test(n)) return false;
  // A place has to be named, and it must not be theirs.
  if (!/\b[Cc]ommut\w*\b.*?\b(?:to|in|into)\b.*?\b[A-Z][a-z]+/.test(label)) return false;
  const home = city ? normalizeLabel(city) : "";
  return home === "" || !` ${n} `.includes(` ${home} `);
}

/** A saved /setup yes or no whose options are worded as sentences. Never where options name a share of time. */
function setupYesNo(f: FieldDescriptor, a: CandidateAnswers): boolean | undefined {
  const q = classifySetupQuestion(f.label, a);
  const ans = q ? setupAnswer(q, a) : undefined;
  if (!ans) return undefined;
  const yes = "yesNo" in ans ? ans.yesNo : "travel" in ans && !(f.options ?? []).some((o) => /%|percent/i.test(o)) ? ans.travel.yes : undefined;
  // The rules picked an option: whatever failed was not the wording.
  return yes === undefined || (f.kind !== "combobox" && resolveSetup(f, ans).kind === "VALUE") ? undefined : yes;
}

/** Permission to text, from the saved answer only; null when the field is not that question. Never falls through. */
function mapTexting(f: FieldDescriptor, a: CandidateAnswers): MappingResult | null {
  if ((TEXT_KINDS.has(f.kind) && f.kind !== "text") || f.kind === "file" || f.kind === "unknown" || !isTextingQuestion(f.label)) return null;
  // A box for a number or a note that only mentions texting is not the permission question.
  if (f.kind === "text" && !/\?/.test(f.label)) return null;
  const answer = textingAnswer(f.label, a.setup?.textsOk, f.options);
  if (answer === undefined) return unanswered(f, "NO_ANSWER");
  if (f.kind === "checkbox") return answer ? { kind: "VALUE", value: true } : unanswered(f, "NO_ANSWER");
  return resolveAnswer(f, { yesNo: answer });
}

/** The /setup answer to this question; null when it is none of them, or nothing is saved (the rules below apply). */
function mapSetupQuestion(f: FieldDescriptor, a: CandidateAnswers): MappingResult | null {
  if (f.kind === "file" || f.kind === "checkbox" || f.kind === "unknown") return null;
  const q = classifySetupQuestion(f.label, a);
  const ans = q ? setupAnswer(q, a) : undefined;
  if (!q || !ans) return null;
  // No clearance, asked as a list: its one "None" choice says so.
  if (q.id === "clearance" && a.clearanceLevel === "none") {
    const at = chooseSavedOption("noClearance", f.options ?? [], "");
    if (at !== null) return { kind: "VALUE", value: f.options![at]! };
    // A level list not opened yet: read whole on the page, never typed into first.
    if (q.ask === "level" && f.kind === "combobox" && !f.options?.length) return { kind: "VALUE", value: "None", choose: "noClearance" };
  }
  return resolveSetup(f, ans);
}

/** The latest degree's level, in words the form can take; the user's when a "completed" list would overstate it. */
function highestEducation(f: FieldDescriptor, a: CandidateAnswers, now: Date): RuleAnswer {
  const finished = () => {
    const at = asksCompleted(f.label) ? completedLevel(a, now) : -1;
    const name = LEVEL_ORDER[at];
    return name ? levelAnswer(name) : undefined;
  };
  const schools = a.history?.education ?? [];
  const latest = schools[0];
  if (!latest?.degree) return finished();
  const typed = f.kind === "text" || f.kind === "textarea";
  const done = isCompleted(latest.endDate, now);
  // A list of completed levels cannot say "expected": the highest finished one answers it, else the user does.
  if (!done && !typed && asksCompleted(f.label)) return finished();
  const degree = latest.degree;
  const hints = degreeHints(degree);
  if (!hints) return finished();
  if (!typed) {
    const listed = f.options ? degreeLevelOption(degree, f.options) : null;
    return listed ? { text: listed } : { text: hints[0], alt: hints.slice(1), match: "contains" };
  }
  const level = (hints[0] ?? "").replace("Degree", "degree");
  if (done) return { text: level };
  const field = latest.field?.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  return { text: `${level}${field ? ` in ${field}` : ""}, ${expectedText(latest.endDate)}` };
}

/** "Are you ...?" and "Do you have ...?" ask for a yes or a no, not for an address or a number. */
const ASKS_ABOUT_YOU_RE = /^(are you|do you (have|currently|hold|possess)|have you)\b/;

/** An age below 18 that someone 18 or older has necessarily reached. */
const YOUNGER_AGE_RE =
  /\b(1[4-7]|fourteen|fifteen|sixteen|seventeen) ((years? )?(of age )?(or|and) (older|over|above)|years? (of age|old))\b|\bat least (1[4-7]|sixteen) years? (of age|old)\b/;

const PROVIDING_RE =
  /^are you currently providing services to any ([\w&. -]{2,40}?) entity as an independent contractor or contract labor,? and ?\/? ?or do you have an active @([a-z0-9-]+(?:\.[a-z0-9-]+)+) e ?mail( address)?\s*\??\s*\*?$/i;

/** No current job there and no address there: "No". Anything else is the user's. */
function providesServices(label: string, a: CandidateAnswers): boolean | undefined {
  const m = PROVIDING_RE.exec(plainQuestion(label));
  const [, company, domain] = m ?? [];
  const work = a.history?.work ?? [];
  if (!company || !domain || work.length === 0) return undefined;
  const current = [a.currentCompany, ...work.filter((w) => !w.endDate).map((w) => w.company)].filter((e): e is string => !!e);
  const theirs = a.email?.toLowerCase().endsWith(`@${domain.toLowerCase()}`) === true;
  return theirs || mayBeEmployer(company, current, "") ? undefined : false;
}

const GENERAL_DYNAMICS_RE =
  /^are you (currently or formerly|currently or previously) employed by a general dynamics company\? ?if yes,? please select the most recent general dynamics company\.? ?if no,? select [^a-z]{0,2}none[^a-z]{0,3}\*?$/i;
const GENERAL_DYNAMICS = ["General Dynamics", "GDIT", "Gulfstream", "Bath Iron Works", "Electric Boat", "NASSCO", "Jet Aviation", "European Land Systems", "CSRA"];

function neverGeneralDynamics(a: CandidateAnswers): boolean {
  const employers = [a.currentCompany, ...(a.history?.work ?? []).map((w) => w.company)].filter((e): e is string => !!e);
  return (
    a.previouslyEmployedAtEmployer !== true && (a.history?.work.length ?? 0) > 0 &&
    !GENERAL_DYNAMICS.some((company) => mayBeEmployer(company, employers, ""))
  );
}

/** Work for a government or military is its own fact, never "have you worked at this company". */
const GOVERNMENT_EMPLOYER_RE = /\b(government|military|armed forces|federal agency)\b/;

const RESIDENT_OF_RE = /^are you (currently )?a resident of (the )?((state|commonwealth) of )?([a-z .]{4,30}?)\s*\??\s*\*?$/i;

function residentOf(label: string): string | null {
  const name = RESIDENT_OF_RE.exec(plainQuestion(label))?.[5];
  return name ? (findRegion(name.trim())?.name ?? null) : null;
}

/** What someone is or was paid is never answered with what they want. */
const PAST_PAY_RE = /\b(history|previous|former|past|last|most recent|prior) |\b(salary|pay|compensation) history\b|\bcurrent (base |annual )?(salary|pay|compensation)\b(?! expectations?)/;

/** Rules that hand out the candidate's own details: never for a box about somebody else (other-party.ts). */
const OWN_DETAIL_RULES: ReadonlySet<string> = new Set([
  "firstAndLastName", "firstName", "lastName", "fullName", "email", "phone", "linkedin", "githubOrPortfolio", "github", "portfolio", "website", "ownSiteAsk",
  "currentCompany", "currentTitle", "cityCountry", "city", "location", "region", "country", "postalCode", "addressLine1", "addressLine2", "county",
  "residenceState", "school", "degree", "discipline", "educationDate",
]);
/** Inside a work-history or school entry these describe the entry, which holds no home or contact details. */
const HOME_RULES: ReadonlySet<string> = new Set([
  "firstAndLastName", "firstName", "lastName", "fullName", "email", "phone", "cityCountry", "city", "location", "region", "country", "postalCode",
  "addressLine1", "addressLine2", "county", "residenceState",
]);

/** Rules that write a contact detail: an email, a number, a name, an address or a link. */
const PERSON_RULES: ReadonlySet<string> = new Set([
  "firstAndLastName", "firstName", "lastName", "fullName", "email", "phone", "linkedin", "githubOrPortfolio", "github", "portfolio", "website",
]);
const PLACE_RULES: ReadonlySet<string> = new Set(["cityCountry", "city", "location", "addressLine1", "addressLine2", "county", "postalCode"]);

const ASKING_RE = /^(if (so|yes) )?(are|is|do|does|did|have|has|had|were|was|may|can|could|would|will|should) (you|we|your|this|there|i)\b|\b(whether|do you|are you|have you|did you)\b/;
const REQUESTING_RE = /\b(provide|share|enter|list|add|include|give|tell|type|drop|paste|leave|send|write)\b/;
/** "Do you have an @acme.com address?" asks about ties to a company; "name@domain.com" only shows the shape. */
const COMPANY_ADDRESS_RE = /(^|[^\w.+-])@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/i;

/**
 * A question ABOUT contact details is not a box FOR them, whatever words it holds: a yes/no, a tick or a pick is never
 * one (a city or location picker is), and neither is a text box whose label asks "do you ...?" without asking for it.
 */
export function isContactQuestion(rule: string, f: { label: string; kind: string }): boolean {
  const person = PERSON_RULES.has(rule);
  if (!person && !PLACE_RULES.has(rule)) return false;
  if (f.kind === "radio" || f.kind === "checkbox" || f.kind === "checkboxes" || f.kind === "yesno") return true;
  const picker = f.kind === "select" || f.kind === "combobox";
  if (picker && person) return true;
  if (COMPANY_ADDRESS_RE.test(f.label)) return true;
  if (f.kind !== "text" && f.kind !== "textarea" && !picker) return false;
  const n = normalizeLabel(f.label);
  // "Where are you located?" holds "are you" without being a yes/no.
  if (/^where (are|do) you\b/.test(n)) return false;
  return ASKING_RE.test(n) && !REQUESTING_RE.test(n);
}

const ruleFor = (n: string, f: FieldDescriptor): Rule | undefined => RULES.find((r) => r.test(n, f) && !isContactQuestion(r.name, f));

const notTheirs = (rule: string, f: { label: string; section?: string }): boolean =>
  (OWN_DETAIL_RULES.has(rule) && isAboutAnotherParty(f.label)) || (HOME_RULES.has(rule) && isHistorySection(f.section));

const SPONSORSHIP_ASK_RE = /\bsponsor(s|ship|ing|ed)?\b|\bvisa\b|\bimmigration (petition|sponsorship|support|case|filing)s?\b/;

/** Whether a work authorization question is about the United States, which is all the saved answer describes. */
function asksAboutUsWork(n: string, a: CandidateAnswers): boolean {
  // "The country of the job" is not the United States when the posting says it is elsewhere.
  if (a.jobOutsideUS && !US_RE.test(n)) return false;
  const namesCountry = /\bwork in\b|\bto work (in|within)\b/.test(n);
  // "the country where the job is located" / "the country for which you are applying" / "this country" name no
  // specific country: the user applies to US roles (job criteria), so the US answer applies.
  const genericCountry = /\b(the|this|that) country\b/.test(n) && !/\b(canada|uk|united kingdom|india|germany|ireland|france|japan|australia|mexico|brazil|singapore)\b/.test(n);
  return !namesCountry || US_RE.test(n) || genericCountry;
}

/** The saved sponsorship answers are about working in the United States: a job elsewhere is another question. */
const asksAboutUsJob = (n: string, a: CandidateAnswers): boolean => !a.jobOutsideUS || US_RE.test(n);

/** "I do not and will not require sponsorship ...", from a list worded as sentences: only for someone who never will. */
function neverSponsored(options: readonly string[] | undefined, a: CandidateAnswers): string | null {
  if (!options || a.requiresSponsorship !== false || a.requiresSponsorshipFuture !== false || matchYesNoOption([...options], false)) return null;
  return uniqueOrNull(options.filter((o) => {
    const t = normalizeLabel(o);
    return /\bsponsor/.test(t) && /\b(not|never|no)\b/.test(t) && /\b(will not|won t|never|future|ever|any point)\b/.test(t) && !/\b(but|however|right now|currently|at this time)\b/.test(t);
  }));
}

/** Months worked outside internships since finishing school; 0 while the degree is still running. Null = cannot tell. */
function monthsAfterDegree(a: CandidateAnswers, now: Date): number | null {
  const ends = (a.history?.education ?? []).map((e) => e.endDate);
  if (ends.length === 0) return null;
  const last = ends.reduce<string>((max, e) => ((e ?? "9999-12") > max ? (e ?? "9999-12") : max), "");
  if (!isCompleted(last, now)) return 0;
  const jobs = a.history?.work ?? [];
  const after = jobs.filter((j) => j.startDate.slice(0, 7) >= last.slice(0, 7));
  // A job from before that ran on is counted by nobody but the user.
  if (monthsOutsideInternships(jobs, now) !== monthsOutsideInternships(after, now)) return null;
  return monthsOutsideInternships(after, now);
}

/** "Yes, I live locally" / "Yes, but I will need to relocate": which yes is true, from the saved home and willingness to move. */
function localOrMoving(n: string, options: readonly string[] | undefined, a: CandidateAnswers): RuleAnswer {
  const yeses = (options ?? []).filter((o) => /^yes\b/i.test(o.trim()));
  const moving = yeses.filter((o) => /\brelocat|\bmov(e|ing)\b/i.test(o));
  const local = yeses.filter((o) => !moving.includes(o) && /\b(local(ly)?|live|based|located|already)\b/i.test(o));
  if (moving.length !== 1 || local.length !== 1) return undefined;
  const home = a.city ? normalizeLabel(a.city) : "";
  if (home && ` ${n} `.includes(` ${home} `)) return { text: local[0]! };
  return a.willingToRelocate === true && !a.jobOutsideUS ? { text: moving[0]! } : { none: true };
}

const SITUATION_RE = /\bwhere are you (currently )?(based|located|living)\b|\bdescribes? your (current )?(situation|location|relocation \w+)\b/;
const CITY_NICKNAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(NYC|New York City|Manhattan|Brooklyn)\b/, "NY"],
  [/\b(San Francisco|Bay Area|Silicon Valley|Los Angeles|San Diego)\b/, "CA"],
];

/**
 * "Which option best describes your situation?", from sentences about living near an office: the one that says they
 * would move, for someone who saved that and whose home is in another state. In the same state it is theirs to judge.
 */
function movingSentence(label: string, options: readonly string[] | undefined, a: CandidateAnswers): RuleAnswer {
  if (!options || a.willingToRelocate !== true || a.jobOutsideUS) return undefined;
  const home = usStateCode(a.residenceState ?? a.region ?? "");
  const said = [plainQuestion(label), ...options].join(" \n ");
  const places = [...[...said.matchAll(CITY_STATE_RE)].map((m) => usStateCode(m[1] ?? "")), ...CITY_NICKNAMES.flatMap(([re, state]) => (re.test(said) ? [state] : []))];
  if (home === null || places.length === 0 || !places.every((p) => p !== null && p !== home)) return undefined;
  const moving = options.filter((o) => o.split(/,|;|\bbut\b|\band\b/i).some((part) => /\brelocat|\bmov(e|ing)\b/i.test(part)) && !o.split(/,|;|\bbut\b|\band\b/i).some((part) => /\brelocat|\bmov(e|ing)\b/i.test(part) && /\b(not|no|never|cannot|unable|unwilling)\b|n['\u2019]t\b/i.test(part)));
  return moving.length === 1 ? { text: moving[0]!, flag: "check" } : undefined;
}

const LIVES_IN_RE = /^(do|are) you (currently )?(live|reside|living|residing|based|located) in (the )?(.{2,40}?)\s*\??\s*\*?$/i;

/** A town and at most its state ("Ottawa", "Austin, TX"); areas, regions and time zones are not one. */
const TOWN_RE = /^[A-Z][\p{L}.'\u2019-]+(?: [A-Z][\p{L}.'\u2019-]+){0,2}(?:, ?[A-Z][\p{L}. ]+)?$/u;
const NOT_A_TOWN_RE = /\b(area|bay|valley|region|county|metro\w*|time ?zone|time|coast|midwest|triangle|state|north|south|east|west\w*|us|uk|eu|europe|america)\b/i;

const BOROUGH_RE = /^(manhattan|brooklyn|queens|bronx|staten island|philly|vegas)$/;

/** "Do you live in <country, state or town>?", from the saved home. Undefined = another question, or not told. */
function livesThere(label: string, a: CandidateAnswers): boolean | undefined {
  const place = LIVES_IN_RE.exec(plainQuestion(label))?.[5]?.trim();
  if (!place) return undefined;
  const region = findRegion(place);
  const homeRegion = a.residenceState ?? a.region;
  if (region) return homeRegion ? findRegion(homeRegion)?.name === region.name : undefined;
  const country = findCountry(place);
  if (country) {
    const home = a.country ? (countriesNamed(a.country)[0] ?? findCountry(a.country)) : undefined;
    // A saved country that the saved state or province contradicts settles nothing: never a "Yes" to living there.
    if (home === country && country === "United States" && homeRegion && usStateCode(homeRegion) === null) return undefined;
    return home ? home === country : undefined;
  }
  if (!a.city || !TOWN_RE.test(place) || NOT_A_TOWN_RE.test(place)) return undefined;
  const [town, state] = place.split(",").map((p) => p.trim());
  const [asked, mine] = [normalizeLabel(town ?? ""), normalizeLabel(a.city)];
  // "New York City", "NYC" or "Brooklyn" may be home to someone who saved "New York": theirs to say.
  if (asked !== mine) return asked.startsWith(`${mine} `) || mine.startsWith(`${asked} `) || /^[A-Z]{2,4}$/.test(town ?? "") || BOROUGH_RE.test(asked) ? undefined : false;
  // The same name in a state not told apart is the user's.
  return !state ? true : homeRegion ? findRegion(state)?.name === findRegion(homeRegion)?.name : undefined;
}

/** Several options that are all the saved source ("LinkedIn Post", "LinkedIn Sponsored Job/Ad"): the one about jobs. */
function sameSourceOption(options: readonly string[], source: string): string | null {
  const saved = normalizeLabel(source);
  if (options.some((o) => normalizeLabel(o) === saved)) return null;
  const own = options.filter((o) => normalizeLabel(o).startsWith(`${saved} `));
  return own.length > 1 ? uniqueOrNull(own.filter((o) => /\bjobs?\b/i.test(o))) : null;
}

const GRADUATE_BY_RE = /^are you a recent graduate\b.*\bor (will|do) you (expect to |plan to )?graduate (by|before|on or before)\b|^will you (have )?graduated? (by|before|on or before)\b/;
const BY_DATE_RE = /\b(by|before)\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+(?:(\d{1,2})(?:st|nd|rd|th)?,?\s+)?(20\d{2})\s*\??\s*\*?$/i;
const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/**
 * "Are you a recent graduate in Computer Science, ... or will you graduate by December 31, 2026?", from the saved
 * graduation month. Named fields must hold the candidate's own; "No" is only for a question about the date alone.
 */
function graduatesBy(label: string, a: CandidateAnswers): boolean | undefined {
  const asked = plainQuestion(label);
  const end = /^(\d{4})-(\d{2})/.exec(a.educationEnd ?? "");
  const by = BY_DATE_RE.exec(asked);
  if (!end || !by) return undefined;
  const late = Number(end[1]) * 12 + Number(end[2]) - (Number(by[4]) * 12 + MONTH_NAMES.indexOf(by[2]!.toLowerCase()) + 1);
  // Only the month is saved: within the month named, a day in it (or a "before") cannot be told.
  if (late === 0 && (by[3] ? Number(by[3]) < 30 : by[1]!.toLowerCase() === "before")) return undefined;
  if (!/^are you a recent graduate\b/i.test(asked)) return late <= 0;
  if (late > 0 || late < -12) return undefined;
  const field = normalizeLabel((a.educationField ?? "").replace(/\([^)]*\)/g, " "));
  return !/\brecent graduate (in|of|with)\b/i.test(asked) || (field !== "" && ` ${normalizeLabel(asked)} `.includes(` ${field} `)) ? true : undefined;
}

const HAVE_OR_EXPECT_DEGREE_RE = /^do you (?:currently )?have,? or (?:do you |will you )?(?:expect|plan) to (?:complete|have|receive|earn|obtain|finish)\b(.{0,40}?)\b(?:a |an )?(associate|bachelor|master|doctora)[\w'\u2019]*(?: degree)?\b(.*)$/i;

/**
 * "Do you have, or expect to complete before your start date, a bachelor's degree in Computer Science or a related
 * field ...?": only ever "Yes", from a dated degree of that level or higher whose field the question names.
 */
function haveOrExpectDegree(label: string, a: CandidateAnswers): RuleAnswer {
  const m = HAVE_OR_EXPECT_DEGREE_RE.exec(plainQuestion(label));
  const [, when = "", level = "", rest = ""] = m ?? [];
  const field = normalizeLabel((a.educationField ?? "").replace(/\([^)]*\)/g, " "));
  const end = a.educationEnd?.slice(0, 7);
  if (!m || !end || /\b(not|20\d{2})\b/i.test(`${when} ${rest}`)) return undefined;
  // "Before your start date" needs a start date that is not before the degree ends.
  if (/\bstart/i.test(when) && !(a.earliestStartDate && a.earliestStartDate.slice(0, 7) >= end)) return undefined;
  const wanted = ({ associate: "associate", bachelor: "bachelor", master: "master", doctora: "doctorate" } as const)[level.toLowerCase() as "associate"];
  const mine = a.degree ? entryLevel(a.degree) : -1;
  if (mine < LEVEL_ORDER.indexOf(wanted)) return undefined;
  const named = /^\s*(?:in|of)\b/i.test(rest);
  return !named || (field !== "" && ` ${normalizeLabel(rest)} `.includes(` ${field} `)) ? { yesNo: true } : undefined;
}

const RULES: Rule[] = [
  {
    name: "enrolledAfter",
    test: (n, f) => f.kind !== "textarea" && ENROLLED_AFTER_RE.test(n),
    answer: (n, _f, a) => yesNo(enrolledAfter(n, a)),
  },
  {
    name: "graduationDate",
    test: (_n, f) => f.kind !== "textarea" && isGraduationDateLabel(f.label),
    answer: (_n, f, a) => graduationAnswer(f, a),
  },
  {
    // "A GED or high school diploma at least": whoever attended college or finished school has it.
    name: "highSchoolMinimum",
    test: (n, f) => f.kind !== "textarea" && isHighSchoolMinimum(n),
    answer: (_n, _f, a) =>
      (a.history?.education ?? []).some((e) => /\b(university|college|high school)\b/i.test(`${e.institution} ${e.degree ?? ""}`) || (e.degree && degreeHints(e.degree))) ? yesNo(true) : undefined,
  },
  {
    // "Have you graduated yet?": from the saved graduation month. During that month only the user knows.
    name: "graduatedYet",
    test: (n, f) => f.kind !== "textarea" && /^have you (already )?graduated( (yet|already))?( from (college|university))?$/.test(n),
    answer: (_n, _f, a, now) => {
      const end = a.educationEnd?.slice(0, 7);
      const month = now.toISOString().slice(0, 7);
      return end && /^\d{4}-\d{2}$/.test(end) && end !== month ? yesNo(end < month) : undefined;
    },
  },
  {
    name: "haveOrExpectDegree",
    test: (_n, f) => f.kind !== "textarea" && HAVE_OR_EXPECT_DEGREE_RE.test(plainQuestion(f.label)),
    answer: (_n, f, a) => haveOrExpectDegree(f.label, a),
  },
  {
    // "In which of these countries are you seeking to work?": the country they may work in, for a job there.
    name: "countryToWorkIn",
    test: (n, f) => !TEXT_KINDS.has(f.kind) && /\b(which|what)\b.*\bcountr(y|ies)\b.*\b(seeking|planning|intending|applying|hoping|wanting) to work\b/.test(n) && !/\b(citizen\w*|national\w*|not)\b/.test(n),
    answer: (_n, _f, a) => (a.authorizedToWorkInUS === true && !a.jobOutsideUS && a.country && countryCandidates(a.country)[0] === "United States" ? { text: "United States", alt: ["United States of America", "USA", "US"] } : undefined),
  },
  {
    // Only ever "Yes", and only when the captured posting states a level the candidate has finished.
    name: "meetsEducation",
    test: (n, f) => f.kind !== "textarea" && EDUCATION_REQUIREMENT_RE.test(n),
    answer: (n, _f, a, now) =>
      a.requiredEducation && !/\bnot\b/.test(n) && completedLevel(a, now) >= LEVEL_ORDER.indexOf(a.requiredEducation) ? yesNo(true) : undefined,
  },
  {
    name: "cityCountry",
    test: (n) => CITY_COUNTRY_RE.test(n),
    answer: (_n, _f, a) => {
      if (!a.city || !a.country) return undefined;
      const region = a.region ? (findRegion(a.region)?.name ?? a.region) : undefined;
      return { text: [a.city, region, countryCandidates(a.country)[0]].filter(Boolean).join(", ") };
    },
  },
  {
    name: "experienceYears",
    test: (_n, f) => isExperienceYearsLabel(f.label) || isSoftwareYearsLabel(f.label),
    answer: (_n, f, a, now) => {
      const count = isSoftwareYearsLabel(f.label) ? (work: ResumeData["work"], at: Date) => monthsInSoftware(work, at, !excludesInternships(f.label)) : excludesInternships(f.label) ? monthsOutsideInternships : monthsWorked;
      const months = !a.history ? null : countsAfterDegree(f.label) ? monthsAfterDegree(a, now) : count(a.history.work, now);
      if (months === null) return undefined;
      if (f.kind === "text" || f.kind === "textarea") return { text: yearsText(months) };
      // A menu not opened yet: its whole list is read on the page and the range picked there.
      if (!f.options?.length) return f.kind === "combobox" ? { text: yearsValue(months), choose: "years" } : undefined;
      const option = yearsOption(months, f.options);
      return option ? { text: option } : undefined;
    },
  },
  {
    // Counted from the dated jobs, so only where internships are ruled out by the question itself.
    name: "experienceAtLeast",
    test: (_n, f) => f.kind !== "textarea" && yearsThreshold(f.label) !== null,
    answer: (_n, f, a, now) => {
      const asked = yearsThreshold(f.label);
      const months = a.history ? monthsOutsideInternships(a.history.work, now) : null;
      return !asked || months === null ? undefined : yesNo(asked.over ? months > asked.years * 12 : months >= asked.years * 12);
    },
  },
  {
    name: "highestEducation",
    test: (_n, f) => isHighestEducationLabel(f.label),
    answer: (_n, f, a, now) => highestEducation(f, a, now),
  },
  {
    // Employer-specific: never a name. "No" only for a required one, when the saved source is plainly not a referral.
    name: "employeeReferral",
    test: (n) => EMPLOYEE_REFERRAL_RE.test(n) || REFERRER_NAME_RE.test(n),
    answer: (n, f, a) => {
      if (!f.required || !notReferred(a)) return undefined;
      return REFERRER_NAME_RE.test(n) ? (TEXT_KINDS.has(f.kind) ? { text: "N/A", flag: "check" } : undefined) : yesNo(false);
    },
  },
  {
    // First: these long labels can contain words other rules look for. Only choice and one-line fields.
    name: "compliance",
    test: (n, f) => f.kind !== "textarea" && classifyComplianceQuestion(n) !== null,
    answer: (n, f, a) => {
      const topic = classifyComplianceQuestion(n);
      if (topic === null) return undefined;
      if (topic === "aiToolsUsage") {
        // A multiple choice only: a saved level is not a written description.
        return a.aiToolsUsage && !TEXT_KINDS.has(f.kind) ? { text: a.aiToolsUsage, choose: "aiUsage" } : undefined;
      }
      const v = attestation(topic, a);
      return v === undefined ? undefined : { text: v ? "Yes" : "No", choose: "attestation" };
    },
  },
  {
    name: "offerDeadline",
    test: (n) => isOfferDeadlineLabel(n),
    answer: (_n, f, a, now) => {
      const d = a.offerDeadline;
      // A saved deadline that has passed is stale: the human answers.
      if (!d || (d.hasDeadline && d.date !== undefined && d.date < isoDay(now))) return undefined;
      return TEXT_KINDS.has(f.kind) ? { text: offerDeadlineText(d) } : { yesNo: d.hasDeadline };
    },
  },
  {
    name: "rankedPreference",
    test: (n, f) => f.kind !== "textarea" && classifyRanked(n) !== null,
    answer: (n, f, a) => rankedAnswer(n, f, a),
  },
  {
    name: "ageEighteen",
    test: (n, f) => f.kind !== "textarea" && AGE_RE.test(n) && !NOT_AGE_RE.test(n),
    answer: (_n, _f, a) => yesNo(a.is18OrOlder),
  },
  {
    name: "ageUnderEighteen",
    test: (n, f) => f.kind !== "textarea" && YOUNGER_AGE_RE.test(n) && !NOT_AGE_RE.test(n),
    // Under 18 saved could still be old enough: the user says.
    answer: (_n, _f, a) => (a.is18OrOlder === true ? yesNo(true) : undefined),
  },
  {
    name: "gpa",
    test: (n, f) => isGpaQuestion(n) && (f.kind !== "textarea" || isShortFactLabel(f.label)),
    answer: (n, _f, a) => {
      const gpa = gpaFor(n, a);
      return gpa ? { text: gpa, choose: "gpa" } : undefined;
    },
  },
  {
    name: "gpaOtherLevel",
    test: (n, f) => (f.kind === "select" || f.kind === "radio" || f.kind === "combobox") && higherGpaLevels(n) !== undefined,
    answer: (n, _f, a) => noHigherGpa(n, a),
  },
  {
    name: "codingLanguage",
    test: (n, f) => f.kind !== "textarea" && isCodingLanguageChoice(n, f),
    answer: (_n, f, a) => {
      const saved = a.preferredCodingLanguage;
      if (!saved) return undefined;
      // A box asking for one language takes the first of a saved list; one asking for several takes it as written.
      const one = f.kind === "text" && !/\blanguages\b|all that apply/i.test(f.label);
      return { text: one ? searchTextFor("codingLanguage", saved) : saved, choose: "codingLanguage" };
    },
  },
  {
    name: "residentOf",
    test: (_n, f) => f.kind !== "textarea" && residentOf(f.label) !== null,
    answer: (_n, f, a) => {
      const saved = a.residenceState ? findRegion(a.residenceState)?.name : undefined;
      return saved ? yesNo(saved === residentOf(f.label)) : undefined;
    },
  },
  {
    name: "generalDynamics",
    test: (_n, f) => GENERAL_DYNAMICS_RE.test(plainQuestion(f.label)),
    answer: (_n, _f, a) => (neverGeneralDynamics(a) ? { text: "None" } : undefined),
  },
  {
    // Only "No", and only from the dated history: which kind of past or present employment applies is the user's call.
    name: "currentOrFormerEmployee",
    test: (_n, f) => currentOrFormerCompany(f.label) !== null,
    answer: (_n, f, a) =>
      a.previouslyEmployedAtEmployer !== true && workedThere(currentOrFormerCompany(f.label), f.label, a) === false ? yesNo(false) : undefined,
  },
  {
    name: "currentEmployee",
    test: (n) => isCurrentEmployeeQuestion(n),
    answer: (_n, f, a) => yesNo(currentEmployeeAnswer(f.label, a)),
  },
  {
    // Before anything that might half-match: we cannot know.
    name: "previouslyApplied",
    test: (n) => isPreviouslyAppliedQuestion(n),
    answer: () => undefined,
  },
  {
    name: "previouslyEmployed",
    test: (n, f) => !GOVERNMENT_EMPLOYER_RE.test(n) && ((PREVIOUSLY_EMPLOYED_RE.test(n) && !WORKED_ON_RE.test(n)) || workedBeforeCompany(f.label) !== null),
    // Options are often sentences, not Yes/No (Affirm: "I have not previously been employed at Affirm", "I have been
    // employed at Affirm as a full-time employee", ...). "No" also tries the negative sentence; "Yes" stays Yes/No only,
    // because which kind of past employment applies is the human's call.
    answer: (_n, f, a) => {
      // "Have you worked with APIs before?" reads like a company's name: "with" is about the employer only by its name.
      if (workedWithSomethingElse(f.label, a)) return undefined;
      const saved = a.previouslyEmployedAtEmployer;
      const history = workedThere(workedBeforeCompany(f.label), f.label, a);
      // The dated history can say "No" by itself; a saved "No" it contradicts is the user's to sort out.
      const v = saved === true ? true : history === true ? undefined : history === false ? false : saved;
      if (v === undefined) return undefined;
      if (v) return yesNo(true);
      if (f.kind === "combobox") return { text: "No", alt: ["I have not", "have not previously", "never", "not previously"], match: "contains" };
      const neg = (f.options ?? []).find((o) => /\b(have not|haven.?t|never|not previously)\b/i.test(o));
      return neg ? { text: neg } : yesNo(false);
    },
  },
  {
    // Office attendance only; relocation questions are left to the relocation rule.
    name: "inOffice",
    test: (n, f) => f.kind !== "textarea" && isOfficeAttendanceLabel(n),
    answer: (n, f, a) => {
      const able = officeAnswer(n, a.inOfficeOk);
      return able === true ? (localOrMoving(n, f.options, a) ?? yesNo(true)) : yesNo(able);
    },
  },
  // Before firstName/lastName, which would each take half of it. No preferred first name is stored.
  {
    name: "providingServices",
    test: (_n, f) => PROVIDING_RE.test(plainQuestion(f.label)),
    answer: (_n, f, a) => yesNo(providesServices(f.label, a)),
  },
  { name: "firstAndLastName", test: (n) => /\bfirst (and |or )?last names?\b/.test(n), answer: (_n, _f, a) => text(a.fullName) },
  { name: "firstName", test: (n) => /\b(first name|given name|preferred name|preferred first name)\b/.test(n), answer: (_n, _f, a) => text(a.firstName) },
  { name: "lastName", test: (n) => /\b(last name|surname|family name)\b/.test(n), answer: (_n, _f, a) => text(a.lastName) },
  { name: "fullName", test: (n) => /^(your |legal )?name$|\b(full name|legal name)\b/.test(n), answer: (_n, _f, a) => text(a.fullName) },
  { name: "email", test: (n) => /\be ?mail\b/.test(n) && !ASKS_ABOUT_YOU_RE.test(n), answer: (_n, _f, a) => text(a.email) },
  {
    // Before "phone": the type of the phone is never the number.
    name: "phoneType",
    test: (n) => /\b(phone|device) (device )?type\b|\btype of (phone|device)\b/.test(n),
    answer: () => ({ text: "Mobile", alt: ["Cell", "Mobile Phone", "Personal Cell", "Cell Phone"] }),
  },
  { name: "phone", test: (n) => /\b(phone|mobile|cell|telephone)\b/.test(n) && !ASKS_ABOUT_YOU_RE.test(n), answer: (_n, _f, a) => text(a.phone) },
  { name: "linkedin", test: (n) => /\blinkedin\b/.test(n), answer: (_n, _f, a) => text(a.linkedinUrl) },
  { name: "ownSiteAsk", test: isOwnSiteAsk, answer: (_n, f, a) => ownSiteAsk(f, a) },
  {
    name: "githubOrPortfolio",
    test: (n) => /\bgithub\b/.test(n) && /\b(portfolio|website|personal site)\b/.test(n),
    answer: (n, f, a) => ownSite(a.githubUrl ?? a.portfolioUrl ?? a.websiteUrl, n, f, a),
  },
  { name: "github", test: (n) => /\bgithub\b/.test(n), answer: (_n, _f, a) => text(a.githubUrl) },
  { name: "portfolio", test: (n) => /\bportfolio\b/.test(n), answer: (n, f, a) => ownSite(a.portfolioUrl ?? a.websiteUrl, n, f, a) },
  { name: "website", test: (n) => /\b(website|personal site|personal url|homepage|web site)\b/.test(n), answer: (n, f, a) => ownSite(a.websiteUrl ?? a.portfolioUrl, n, f, a) },
  {
    name: "currentCompany",
    test: (n) => /\b(current|present|most recent|latest) (company|employer|organi[sz]ation)\b/.test(n),
    answer: (_n, _f, a) => text(a.currentCompany),
  },
  {
    name: "currentTitle",
    test: (n) => /\b(current|present|most recent|latest) (job |role |position )?title\b|\bcurrent (role|position)\b/.test(n),
    answer: (_n, _f, a) => text(a.currentTitle),
  },
  {
    name: "city",
    test: (n) =>
      /\blocation\b.*\bcity\b|\bcity\b.*\blocation\b/.test(n) || (/\bcity\b/.test(n) && n.split(" ").length <= 4) || /^(town|town city|city town|town or city|city or town)$/.test(n),
    answer: (n, f, a) => {
      if (!a.city) return undefined;
      // "Location (City)" on Greenhouse is a text input with suggestions: type "City, Region", then click the city's suggestion.
      if (/\blocation\b/.test(n) && TEXT_KINDS.has(f.kind)) {
        return { text: [a.city, a.region].filter(Boolean).join(", "), suggest: [a.city] };
      }
      // An async react-select: type "City, State" (full state name, as the menu spells it); the actor falls back to "City".
      if (f.kind === "combobox") return { text: cityQuery(a.city, a.region) };
      return { text: a.city, hints: a.region ? [a.region] : [] };
    },
  },
  {
    name: "location",
    test: (n) => /^(current |your )?location$|\bwhere are you (currently )?(located|based)\b/.test(n),
    answer: (_n, f, a) => {
      if (!a.city) return undefined;
      // A free-text box gets "City, Region"; an autocomplete gets "City, State" with the state spelled out.
      return f.kind === "combobox" ? { text: cityQuery(a.city, a.region) } : { text: [a.city, a.region].filter(Boolean).join(", ") };
    },
  },
  {
    name: "region",
    test: (n) => /^(state|province|state province|state or province|region)( of residence)?$/.test(n),
    answer: (_n, _f, a) => text(a.region),
  },
  {
    name: "country",
    test: (n) => /^country( of residence)?$|\bcountry of residence\b/.test(n),
    answer: (_n, f, a) => {
      if (!a.country) return undefined;
      const all = countryCandidates(a.country);
      // Two-letter spellings ("US") are fine for a native select but would match inside other names in a menu.
      const alt = f.kind === "combobox" ? all.filter((c) => normalizeLabel(c).length > 3) : all;
      return { text: all[0], alt, match: "contains" };
    },
  },
  { name: "postalCode", test: (n) => /\b(postal code|zip|zip ?code|postcode|postal zip)\b|^postal( optional)?$/.test(n), answer: (_n, _f, a) => text(a.postalCode) },
  { name: "addressLine1", test: (_n, f) => homeAddressPart(f.label) === "addressLine1", answer: (_n, f, a) => addressAnswer(a.addressLine1, f, a) },
  { name: "addressLine2", test: (_n, f) => homeAddressPart(f.label) === "addressLine2", answer: (_n, _f, a) => text(a.addressLine2) },
  {
    name: "county",
    test: (_n, f) => homeAddressPart(f.label) === "county",
    answer: (_n, _f, a) => {
      if (!a.county) return undefined;
      const bare = a.county.replace(/\s+(county|parish)$/i, "");
      return { text: a.county, alt: [bare, `${bare} County`].filter((c) => c !== a.county) };
    },
  },
  {
    name: "pronouns",
    test: (n) => /\bpronouns?\b/.test(n),
    answer: (_n, _f, a) => (a.pronouns ? withAlt(pronounCandidates(a.pronouns), "contains") : undefined),
  },
  {
    name: "residenceState",
    test: (n) => /\b(state|province)\b.*\b(reside|live)\b|\breside\b.*\b(state|province)\b/.test(n),
    answer: (_n, _f, a) => {
      if (!a.residenceState) return undefined;
      const region = findRegion(a.residenceState);
      return region ? { text: region.name, alt: [region.code] } : { text: a.residenceState };
    },
  },
  {
    // Asks for a status in words, never a yes or a no.
    name: "visaStatus",
    test: (n) => /^(what is )?(your )?(current )?(visa|immigration) status$/.test(n),
    answer: (_n, f, a) => (a.usCitizen === true && TEXT_KINDS.has(f.kind) ? { text: "U.S. Citizen" } : undefined),
  },
  {
    // "Authorized to work for any employer, without sponsorship": yes only when both halves are saved that way.
    name: "authorizedWithoutSponsorship",
    test: (n) => /\bauthori[sz]ed to work\b.*\bwithout\b.*\b(sponsor\w*|visa)\b/.test(n) && !/\b(not|unable|or (will|do|would) you)\b/.test(n),
    answer: (n, _f, a) => {
      if (!asksAboutUsWork(n, a)) return undefined;
      if (a.authorizedToWorkInUS === false || a.requiresSponsorship === true) return yesNo(false);
      return a.authorizedToWorkInUS === true && a.requiresSponsorship === false && a.requiresSponsorshipFuture === false ? yesNo(true) : undefined;
    },
  },
  {
    // Must come before "sponsorship": "in the future" / "at any point" / "maintain authorization" questions.
    name: "sponsorshipFuture",
    test: (n) => SPONSORSHIP_ASK_RE.test(n) && /\b(future|at any point|maintain|ever require|ever need)\b/.test(n),
    answer: (n, f, a) => {
      if (!asksAboutUsJob(n, a)) return undefined;
      const never = neverSponsored(f.options, a);
      if (never) return { text: never };
      if (/\b(without|not|unable|no need)\b|\bauthori[sz]ed\b/.test(n)) return undefined;
      if (/\bnow\b/.test(n)) return yesNo(combinedSponsorship(a.requiresSponsorship, a.requiresSponsorshipFuture));
      return yesNo(a.requiresSponsorshipFuture);
    },
  },
  {
    name: "sponsorship",
    test: (n) => SPONSORSHIP_ASK_RE.test(n),
    // Negated or combined questions ("able to work without sponsorship", "authorized ... and require sponsorship") are ambiguous.
    answer: (n, f, a) => {
      if (!asksAboutUsJob(n, a) || /\b(without|not|unable|no need)\b|\bauthori[sz]ed\b/.test(n)) return undefined;
      const never = neverSponsored(f.options, a);
      return never ? { text: never } : yesNo(a.requiresSponsorship);
    },
  },
  {
    name: "workAuthorization",
    test: (n) => /\bauthori[sz]ed to work\b|\blegally (eligible|entitled|authori[sz]ed)\b|\beligible to work\b|\bright to work\b/.test(n),
    // Only answer for the United States: that is what the stored authorization describes.
    answer: (n, f, a) => {
      if (/\bnot\b/.test(n)) return undefined;
      if (!asksAboutUsWork(n, a)) return undefined;
      // "Eligible to begin immediately": someone who needs sponsorship, or has not said, answers it themselves.
      if (/\bimmediately\b/.test(n) && a.authorizedToWorkInUS === true && a.requiresSponsorship !== false) return undefined;
      const anyEmployer = a.authorizedToWorkInUS === true && a.requiresSponsorship === false && a.requiresSponsorshipFuture === false;
      if (anyEmployer && f.kind === "combobox" && !f.options) return { text: "Yes", alt: ["I am authorized to work in the United States for any employer", "I am authorized to work in this country for any employer"] };
      const at = anyEmployer && f.options && !matchYesNoOption(f.options, true) ? anyEmployerOption(f.options.map(normalizeLabel)) : null;
      if (at !== null) return { text: f.options![at]! };
      return yesNo(a.authorizedToWorkInUS);
    },
  },
  {
    // "Do you currently live in India?", from the saved home country.
    name: "livesThere",
    test: (_n, f) => f.kind !== "textarea" && LIVES_IN_RE.test(plainQuestion(f.label)),
    answer: (_n, f, a) => yesNo(livesThere(f.label, a)),
  },
  {
    name: "relocation",
    // Needing help with the move is another question.
    test: (n) => /\brelocat/.test(n) && !/\b(require|need)\w* .*relocation (assistance|support|package|reimbursement)\b/.test(n),
    // A question about moving abroad is not the one the user answered.
    answer: (n, f, a) => (a.willingToRelocate === undefined || (a.willingToRelocate && (coversAbroad(n) || a.jobOutsideUS === true || namesAbroad(f.label))) ? undefined : { text: a.willingToRelocate ? "Yes" : "No", choose: "relocation" }),
  },
  {
    // The model is not named, so only "any of them is fine" answers it.
    name: "workModel",
    test: (n, f) => f.kind !== "textarea" && isWorkModelQuestion(n),
    answer: (_n, _f, a) => yesNo(a.inOfficeOk === "onsite_ok" ? true : undefined),
  },
  {
    name: "movingSentence",
    test: (n, f) => !TEXT_KINDS.has(f.kind) && SITUATION_RE.test(n) && (f.options ?? []).some((o) => /\brelocat/i.test(o)),
    answer: (_n, f, a) => movingSentence(f.label, f.options, a),
  },
  {
    name: "educationDate",
    test: (n) => EDU_DATE_RE.test(n),
    answer: (n, _f, a) => {
      const m = EDU_DATE_RE.exec(n);
      if (!m) return undefined;
      const ym = m[1] === "start" ? a.educationStart : a.educationEnd;
      const parsed = ym ? /^(\d{4})-(\d{2})/.exec(ym) : null;
      if (!parsed) return undefined;
      const month = MONTHS[Number(parsed[2]) - 1];
      if (m[2] === "year") return { text: parsed[1] };
      return month ? { text: month } : undefined;
    },
  },
  {
    name: "startDate",
    test: (n) => isStartDateLabel(n),
    answer: (_n, f, a, now) => {
      const start = a.earliestStartDate;
      if (!start) return undefined;
      // "Can you start in September 2027?" is a yes or a no.
      if (classifySetupQuestion(f.label)?.id === "startMonths") return undefined;
      // The user's own rule: a day gone by is never typed, the next work day is.
      const day = startDay(start, now);
      if (TEXT_KINDS.has(f.kind)) return { text: formatLongDate(day) };
      return { text: formatLongDate(day), pick: { kind: "startDate", start: day, today: usDay(now), ...(a.educationEnd ? { graduation: a.educationEnd } : {}) } };
    },
  },
  {
    name: "salaryType",
    test: (n) => /\b(salary|pay|compensation) (type|basis|period)\b/.test(n),
    // A figure this large is a yearly one; an hourly or daily wish is never guessed.
    answer: (n, f, a) =>
      a.salaryMin === undefined || a.salaryMin < 10_000 || PAST_PAY_RE.test(n) || TEXT_KINDS.has(f.kind) ? undefined : { text: "Salary", pick: { kind: "yearlyPay" } },
  },
  {
    name: "salary",
    test: (n) => /\b(salary|compensation|pay expectations?|(desired|expected) pay|pay requirements?)\b/.test(n),
    // Only questions asking for a number ("desired salary", "salary expectations"). "Are you comfortable with the
    // compensation range advertised?" is a yes/no judgement for the human, never a number to type.
    answer: (n, f, a) =>
      a.salaryMin === undefined || /\b(comfortable|okay|ok|agree|range advertised|advertised|accept)\b/.test(n) || PAST_PAY_RE.test(n) || !/\b(desired|expect\w*|requirements?|target|minimum|what|range maximum)\b/.test(n) ||
      // The upper box of a pair takes the one saved figure only when the form insists on it.
      (/\bmaximum$/.test(n) && !f.required)
        ? undefined
        : TEXT_KINDS.has(f.kind)
          ? { text: String(a.salaryMin) }
          // A list of ranges: the one that holds the figure.
          : /\brange\b/.test(n) && /\b(desired|expect\w*|target)\b/.test(n)
            ? { text: String(a.salaryMin), pick: { kind: "payRange", amount: a.salaryMin } }
            : undefined,
  },
  {
    name: "source",
    test: (n) => isReferralSourceLabel(n),
    answer: (_n, f, a) => {
      // A saved answer wins; with comboboxes the actor tries each candidate in order.
      // The second choice is for menus that do not offer the first; a text box takes the source itself.
      if (a.referralSource) {
        const several = sameSourceOption(f.options ?? [], a.referralSource);
        if (several) return { text: several, flag: "check" };
        const all = referralCandidates(a.referralSource, a.setup?.referralSecondChoice ?? undefined);
        const saved = withAlt(all, "contains");
        const found = a.jobOrigin;
        if (!found || (f.kind !== "select" && f.kind !== "radio" && f.kind !== "combobox")) return saved;
        // Nothing of theirs on the list: where ApplyOS really found the job comes before "Other", marked to check.
        const own = all.filter((c) => c !== "Other");
        const real = originCandidates(found).filter((c) => !own.some((o) => normalizeLabel(o) === normalizeLabel(c)));
        if (f.kind === "combobox") return { ...withAlt([...own, ...real, "Other"], "contains"), checkIf: real } as RuleAnswer;
        const options = f.options ?? [];
        if (firstMatch(options, own)) return saved;
        const hit = firstMatch(options.filter((o) => fitsOrigin(o, found)), real);
        return hit ? { text: hit, flag: "check" } : saved;
      }
      // Else only where ApplyOS really found the job, and only if the form offers it.
      const origin = a.jobOrigin;
      if (!origin || (f.kind !== "select" && f.kind !== "radio" && f.kind !== "combobox")) return undefined;
      if (f.kind === "combobox") return withAlt(originCandidates(origin), "contains");
      const hit = firstMatch((f.options ?? []).filter((o) => fitsOrigin(o, origin)), originCandidates(origin));
      return hit ? { text: hit } : undefined;
    },
  },
  {
    name: "school",
    test: (n) => /\b(school|university|college|institution)\b/.test(n) && !/\bhigh school\b/.test(n),
    answer: (_n, f, a) => {
      if (!a.school) return undefined;
      // A plain list of schools: token / abbreviation matching picks the page's own spelling.
      const options = f.options ?? [];
      const choiceKind = f.kind === "select" || f.kind === "radio";
      const listed = choiceKind ? chooseSchoolOption(options, a.school) : null;
      if (listed) return { text: listed };
      const [first, ...rest] = schoolCandidates(a.school);
      if (!first) return undefined;
      if (f.kind === "combobox") return { text: first, alt: [...rest, ...OTHER_SCHOOL_OPTIONS], school: true };
      // "Other" only when nothing in the list could be the saved school.
      if (choiceKind && !firstMatch(options, [first, ...rest]) && !options.some((o) => mayBeSchool(o, a.school ?? ""))) {
        const other = options.find(isOtherSchoolOption);
        if (other) return { text: other };
      }
      return { text: first, alt: rest };
    },
  },
  {
    // One box for both: "Bachelor of Science in Computer Science".
    name: "degreeAndMajor",
    test: (n, f) => TEXT_KINDS.has(f.kind) && /\bdegree (and|or|and or|&) (major|field of study|discipline|concentration)\b|\b(major|field of study) and degree\b/.test(n),
    answer: (_n, _f, a) => {
      const field = a.educationField?.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
      const degree = a.degree ? (degreeName(a.degree) ?? degreeHints(a.degree)?.[0]?.replace("Degree", "degree")) : undefined;
      return degree && field ? { text: `${degree} in ${field}` } : undefined;
    },
  },
  {
    name: "degree",
    test: (n) => /\bdegree\b/.test(n),
    answer: (_n, f, a) => {
      const hints = a.degree ? degreeCandidates(a.degree) : undefined;
      if (!a.degree || !hints) return undefined;
      // A list that is known: the exact degree, or the one option of its level. Two that differ are the user's, and
      // nothing is typed to find out. A list naming no degree level at all may be partial: searched as before.
      if (f.options?.length && !TEXT_KINDS.has(f.kind)) {
        const listed = degreeLevelOption(a.degree, f.options) ?? firstMatch([...f.options], hints);
        if (listed) return { text: listed };
        if (f.options.some((o) => degreeHints(o))) return { none: true };
      }
      if (f.options?.length && degreeName(a.degree)) return { text: degreeName(a.degree)! };
      return { text: hints[0], alt: hints.slice(1), match: "contains" };
    },
  },
  {
    name: "discipline",
    test: (n) => /^(discipline|field of study|major)$/.test(n),
    answer: (_n, _f, a) => {
      // "Computer Science (Digital Arts concentration)" -> "Computer Science": menus list the plain discipline.
      const field = a.educationField?.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
      if (!field) return undefined;
      return { text: field, ...(/computer/i.test(field) ? { alt: disciplineAlternates(field) } : {}), match: "contains" };
    },
  },
];

/** How menus word a plain Computer Science; other disciplines keep their own name. */
export function disciplineAlternates(field: string): string[] {
  const all = ["Computer Science", "Computer and Information Science", "Computer Sciences"];
  if (/^computer sciences?$/i.test(field)) return all.filter((v) => v.toLowerCase() !== field.toLowerCase());
  return /computer/i.test(field) ? ["Computer Science"] : [];
}

// ---------- mapping ----------

const needsHuman = (reason: NeedsHumanReason): MappingResult => ({ kind: "NEEDS_HUMAN", reason });

function unanswered(f: FieldDescriptor, reason: NeedsHumanReason): MappingResult {
  return f.required ? needsHuman(reason) : { kind: "SKIP" };
}

/** Asks for something in words: a yes or a no is never the answer. */
const OPEN_ASK_RE = /(?:^|[,.:;!?\u2014-]\s+)(?:what|which|who|where|when|how|please (?:describe|explain|list|specify))\b/i;
const CLOSED_ASK_RE = /^(are|is|do|does|did|will|would|can|could|have|has|had|should|may)\b/i;
const asksOpenly = (label: string): boolean => OPEN_ASK_RE.test(label.trim()) && !CLOSED_ASK_RE.test(label.trim());

function resolveAnswer(f: FieldDescriptor, ans: NonNullable<RuleAnswer>): MappingResult {
  const hasOptions = f.options !== undefined && f.options.length > 0;
  const choiceKind = f.kind === "select" || f.kind === "radio";

  if ("none" in ans) return unanswered(f, "NO_MATCHING_OPTION");
  if ("yesNo" in ans) {
    if (choiceKind) {
      const o = hasOptions ? matchYesNoOption(f.options ?? [], ans.yesNo) : null;
      return o ? { kind: "VALUE", value: o } : unanswered(f, "NO_MATCHING_OPTION");
    }
    // "What is your visa status?" is not answered by "No".
    if (TEXT_KINDS.has(f.kind) && asksOpenly(f.label)) return unanswered(f, "NO_ANSWER");
    if (TEXT_KINDS.has(f.kind) || f.kind === "combobox") return { kind: "VALUE", value: ans.yesNo ? "Yes" : "No" };
    return unanswered(f, "UNSUPPORTED_FIELD");
  }

  if (ans.several && f.kind === "combobox") return { kind: "VALUE", value: ans.several, match: "contains" };
  if (choiceKind && ans.pick) {
    const i = pickSavedAnswer(ans.pick, f.options ?? []);
    const o = i === null ? undefined : f.options?.[i];
    return o === undefined ? unanswered(f, "NO_MATCHING_OPTION") : { kind: "VALUE", value: o };
  }
  if (choiceKind && ans.choose) {
    const i = chooseSavedOption(ans.choose, f.options ?? [], ans.text);
    const o = i === null ? undefined : f.options?.[i];
    return o === undefined ? unanswered(f, "NO_MATCHING_OPTION") : { kind: "VALUE", value: o };
  }
  if (choiceKind) {
    // Candidates are tried in order: the most specific spelling wins even if a looser one also fits another option.
    const o = hasOptions ? firstMatch(f.options ?? [], [ans.text, ...(ans.alt ?? [])]) : null;
    return o ? { kind: "VALUE", value: o, ...(ans.flag ? { flag: ans.flag } : {}) } : unanswered(f, "NO_MATCHING_OPTION");
  }
  if (TEXT_KINDS.has(f.kind) || f.kind === "combobox") {
    return {
      kind: "VALUE",
      value: ans.text,
      ...(ans.hints && ans.hints.length > 0 ? { hints: ans.hints } : {}),
      ...(f.kind === "combobox" && ans.alt && ans.alt.length > 0 ? { alt: ans.alt } : {}),
      ...(f.kind === "combobox" && ans.match ? { match: ans.match } : {}),
      ...(f.kind === "combobox" && ans.choose ? { choose: ans.choose } : {}),
      ...(f.kind === "combobox" && ans.pick ? { pick: ans.pick } : {}),
      ...(f.kind === "combobox" && ans.school ? { school: true } : {}),
      ...(f.kind === "combobox" && ans.checkIf && ans.checkIf.length > 0 ? { checkIf: ans.checkIf } : {}),
      ...(ans.suggest && ans.suggest.length > 0 && f.kind !== "combobox" ? { suggest: ans.suggest } : {}),
      ...(ans.flag && f.kind !== "combobox" ? { flag: ans.flag } : {}),
    };
  }
  return unanswered(f, "UNSUPPORTED_FIELD");
}

const YES_NO = (yes: boolean): RuleAnswer => ({ text: yes ? "Yes" : "No", choose: "attestation" });
const NONE_OPTION_RE = /^none( of (the|these)( above)?| of the above countries)?$/;

/** The saved yes/no or country a screening question asks for; undefined = the saved answers do not settle it. */
function screeningAnswer(q: ScreeningQuestion, label: string, a: CandidateAnswers): RuleAnswer {
  const mine = a.citizenshipCountries ?? [];
  const us = a.usCitizen ?? (mine.includes("United States") ? true : undefined);
  switch (q.topic) {
    case "usCitizen":
      return us === undefined || (q.combined && !us) ? undefined : YES_NO(us);
    case "restrictedCountries": {
      if (mine.length === 0 || mine.some((c) => q.countries.includes(c))) return undefined;
      // Where the user lives must be outside the list too when residency is asked.
      if (q.residency && (!a.country || countriesNamed(a.country).concat(findCountry(a.country) ?? []).every((c) => q.countries.includes(c)))) return undefined;
      return YES_NO(false);
    }
    case "laterResidency":
      return a.residencyAfterCitizenship === undefined ? undefined : YES_NO(a.residencyAfterCitizenship);
    case "heldH1B":
      return a.heldH1B === undefined || (q.current && a.heldH1B) ? undefined : YES_NO(a.heldH1B);
    case "nonCompete":
      return a.nonCompete === undefined ? undefined : YES_NO(a.nonCompete);
    case "futureOpportunities":
      return a.futureOpportunities === undefined ? undefined : YES_NO(a.futureOpportunities);
    case "previouslyApplied": {
      if (!a.noOutsideApplications || !a.appliedCompanyKeys) return undefined;
      const wanted = companyKey(q.company);
      const compact = normalizeLabel(label).replace(/ /g, "");
      // A blank key is a company we cannot name: it may be this one.
      // Another company named (a parent, say): an earlier application to the employer itself may count as well.
      const names = [wanted, a.employerName ? companyKey(a.employerName) : ""].filter(Boolean);
      const maybe = [...a.appliedCompanyKeys].some((k) => k === "" || names.some((w) => k.startsWith(w) || w.startsWith(k)) || (k.length > 3 && compact.includes(k)));
      return wanted === "" || maybe ? undefined : YES_NO(false);
    }
    default:
      return undefined;
  }
}

/**
 * Citizenship, export control, H-1B, non-compete, talent-community and applied-before questions, from the one-time saved
 * answers only. Null when the field is none of these (or an opt-in that is not set, which keeps the ordinary handling).
 */
function mapSavedScreening(
  f: { label: string; kind: FieldKind | "checkboxes"; required: boolean; options?: string[] | undefined; multi?: boolean | undefined },
  a: CandidateAnswers,
): MappingResult | null {
  // A list of statuses under an export-control notice: a saved citizen takes the citizen one, else the user's.
  if (a.usCitizen === true && isExportStatusLabel(normalizeLabel(f.label))) {
    if (f.kind === "combobox" && !f.options) return { kind: "VALUE", value: "U.S. Citizen", choose: "citizenStatus" };
    const at = citizenOption((f.options ?? []).map(normalizeLabel));
    if (at !== null && f.kind !== "checkbox") return { kind: "VALUE", value: f.kind === "checkboxes" ? [f.options![at]!] : f.options![at]! };
  }
  // Two sentences to choose from, whatever heads them: every citizen is a "U.S. Person".
  if (a.usCitizen === true && (f.kind === "radio" || f.kind === "select" || f.kind === "combobox")) {
    const at = usPersonOption((f.options ?? []).map(normalizeLabel));
    if (at !== null) return { kind: "VALUE", value: f.options![at]! };
  }
  const q = classifyScreeningQuestion(f.label);
  if (!q) return null;
  const left: MappingResult = f.required ? { kind: "NEEDS_HUMAN", reason: "NO_ANSWER" } : { kind: "SKIP" };
  if (f.kind === "file" || f.kind === "unknown") return null;
  if (q.topic === "futureOpportunities") {
    if (a.futureOpportunities === undefined || TEXT_KINDS.has(f.kind as FieldKind)) return null;
    if (f.kind === "checkbox") return a.futureOpportunities ? { kind: "VALUE", value: true } : left;
  }
  const options = f.options ?? [];
  if (q.topic === "citizenshipCountry" || q.topic === "latestStatusCountry") {
    // "Whichever was obtained last" is the citizenship only when no residency followed it.
    if (q.topic === "latestStatusCountry" && (a.residencyAfterCitizenship !== false || a.citizenshipCountries?.length !== 1)) return left;
    const mine = a.citizenshipCountries ?? [];
    if (mine.length === 0) return left;
    if (f.kind === "checkboxes" || f.multi) {
      if (options.length === 0) return { kind: "VALUE", value: [...mine], match: "contains" };
      const hits = mine.flatMap((c) => firstMatch(options, countrySpellings(c)) ?? []);
      return hits.length === mine.length ? { kind: "VALUE", value: hits } : left;
    }
    if (TEXT_KINDS.has(f.kind)) return { kind: "VALUE", value: mine.join(", ") };
    // One choice for several citizenships is the user's call.
    const [only] = mine;
    if (mine.length !== 1 || !only) return left;
    const [first, ...rest] = countrySpellings(only);
    if (f.kind === "combobox") return { kind: "VALUE", value: first ?? only, alt: rest.filter((c) => c.length > 3) };
    const hit = firstMatch(options, countrySpellings(only));
    return hit ? { kind: "VALUE", value: hit } : left;
  }
  const answer = screeningAnswer(q, f.label, a);
  if (!answer || !("text" in answer)) return left;
  if (q.topic === "restrictedCountries") {
    const none = options.filter((o) => NONE_OPTION_RE.test(normalizeLabel(o)));
    if (none[0] !== undefined && none.length === 1) return { kind: "VALUE", value: f.kind === "checkboxes" ? [none[0]] : none[0] };
  }
  if (f.kind === "checkbox" || f.kind === "checkboxes") return left;
  return resolveAnswer({ key: "", label: f.label, required: f.required, kind: f.kind as FieldKind, ...(f.options ? { options: f.options } : {}) }, answer);
}

/** True when the label asks a demographic / voluntary self-identification question. */
export function isEeoLabel(label: string): boolean {
  return EEO_RE.test(normalizeLabel(label));
}

const ATTENDANCE_NOTICE_RE =
  /^(please )?(i )?(understand|acknowledge|confirm)( that)? this (is|role is|position is|job is|role requires|position requires)\b.*\b(in person|in (the )?office|on ?site)\b/;
const NOTICE_WITH_MORE_RE = /\b(at will|agree|waive\w*|sponsor\w*|visa|authori[sz]ed|relocation (assistance|package)|salary|compensation|clearance|travel)\b/;

/**
 * "I understand this is an in-person role in <city>": confirmed only for someone who lets ApplyOS acknowledge notices,
 * saved that they work on site, and lives there or is willing to move. Null = not such a notice, or not all saved.
 */
function mapAttendanceNotice(f: { label: string; kind: FieldKind | "checkboxes"; options?: string[] | undefined }, a: CandidateAnswers): MappingResult | null {
  const n = normalizeLabel(f.label);
  if (!ATTENDANCE_NOTICE_RE.test(n) || NOTICE_WITH_MORE_RE.test(n) || a.autoAcknowledge !== true || a.inOfficeOk !== "onsite_ok") return null;
  const here = a.city !== undefined && ` ${n} `.includes(` ${normalizeLabel(a.city)} `);
  if (!here && (a.willingToRelocate !== true || a.jobOutsideUS || coversAbroad(n) || namesAbroad(f.label))) return null;
  if (f.kind === "checkbox") return { kind: "VALUE", value: true };
  if (f.kind === "combobox" && !f.options) return { kind: "VALUE", value: "Yes", choose: "acknowledge" };
  const at = chooseAffirmativeOption(f.options ?? []);
  if (at === null) return null;
  return { kind: "VALUE", value: f.kind === "checkboxes" ? [f.options![at]!] : f.options![at]! };
}

/**
 * Acknowledgments and typed signatures, from the user's own opt-ins only. Null when the field is neither (the normal
 * rules apply). With a toggle off the field stays with the human, even if a later rule would have typed into it.
 */
export function mapAcknowledgment(
  asked: Omit<FieldDescriptor, "key" | "kind"> & { kind: FieldKind | "checkboxes" },
  answers: CandidateAnswers,
  now: Date = new Date(),
): MappingResult | null {
  const f = inPlainWords(asked, answers);
  // Consent to process survey answers reads as EEO and may sit in that section. It is an agreement, never an answer.
  const demographicConsent = isDemographicConsentLabel(f.label);
  if (demographicConsent ? !answers.autoDemographicConsent : f.eeoSection || isEeoLabel(f.label)) return null;
  // Every filler asks here first, so the saved screening answers beat any opt-in agreement toggle.
  // A list of statuses that names citizens, before the rules that leave any "citizenship status" wording to the user.
  if (isWorkStatusLabel(normalizeLabel(f.label)) && f.options && f.kind !== "checkbox" && f.kind !== "checkboxes" && !f.eeoSection) {
    const status = mapWorkStatus({ ...f, key: "", kind: f.kind }, normalizeLabel(f.label), answers);
    if (status?.kind === "VALUE") return status;
  }
  // The saved answer about texting, before the wording ("your agreement to receive ...") reads as an agreement.
  if (!demographicConsent && !f.eeoSection && f.kind !== "checkboxes") {
    const texting = mapTexting({ ...f, key: "", kind: f.kind }, answers);
    if (texting?.kind === "VALUE") return texting;
  }
  const screening = demographicConsent ? null : mapSavedScreening(f, answers);
  if (screening) return screening;
  const human: MappingResult = f.required ? { kind: "NEEDS_HUMAN", reason: "UNSUPPORTED_FIELD" } : { kind: "SKIP" };
  const typed = TEXT_KINDS.has(f.kind as FieldKind);
  if (typed && isSignatureDateLabel(f.label, f.besideSignature)) {
    if (!answers.autoESign || !answers.eSignatureName) return human;
    return { kind: "VALUE", value: formatSignatureDate(f.placeholder ?? f.label, now) };
  }
  // Only a signature is ever typed; every other agreement is a box or a choice.
  if (typed && !isSignatureLabel(f.label)) return null;
  let categories = ackCategories({ label: f.label, nearbyText: f.nearbyText, options: f.options });
  // The one time a description grants anything: a bare "I Acknowledge" box, its whole text read, certifying and no more.
  const box = f.kind === "checkbox" || (f.kind === "checkboxes" && f.options?.length === 1);
  if (categories.length === 0 && box && f.help && f.help.length < HELP_MAX - 10 && isBareAcknowledgment(f.label) && isPureCertification(f.help)) categories = ["ACCURACY_CERTIFICATION"];
  if (categories.length === 0) return typed ? null : mapAttendanceNotice(f, answers);
  if (!ackAllowed(f.label, categories, answers)) return human;
  // What the description bundles in must be allowed on its own, and some terms never are.
  if (f.help && isBinding(f.help) && (hasHardTerms(f.help) || !ackAllowed(f.help, ackCategories({ label: f.help }), answers))) return human;
  if (typed) return { kind: "VALUE", value: answers.eSignatureName ?? "", ack: categories };

  const options = f.options ?? [];
  const index = chooseAffirmativeOption(options);
  const option = index === null ? undefined : options[index];
  switch (f.kind) {
    case "checkbox":
      return { kind: "VALUE", value: true, ack: categories };
    case "checkboxes":
      // One affirmative box; a list holding other boxes too is the human's.
      return option !== undefined && options.length === 1 ? { kind: "VALUE", value: [option], ack: categories } : human;
    case "select":
    case "radio":
      return option === undefined ? human : { kind: "VALUE", value: option, ack: categories };
    case "combobox":
      return { kind: "VALUE", value: categories.includes("AI_NOTICE") || demographicConsent ? "I consent" : "I acknowledge", choose: "acknowledge", ack: categories };
    default:
      return human;
  }
}

/**
 * The field under the words the rules know, when its label is an everyday wording of a question they answer
 * (plain-wordings.ts). Never an EEO question, a box to tick, or a wording the user said is another question.
 */
function inPlainWords<T extends { label: string; kind: string; options?: string[] | undefined; eeoSection?: boolean | undefined }>(f: T, answers: Pick<CandidateAnswers, "unlinked">): T {
  if (f.eeoSection || f.kind === "file" || f.kind === "checkbox" || f.kind === "unknown" || answers.unlinked?.has(normalizeLabel(f.label))) return f;
  const label = plainWording(f.label, f.options);
  return label === null ? f : { ...f, label };
}

/**
 * `eeo` is only passed once the user has consented and the answers could be read; null/undefined leaves EEO fields blank.
 * A label with a legal preamble that no rule answers is tried once more on its final question (preamble.ts).
 */
export function mapField(asked: FieldDescriptor, saved: CandidateAnswers, eeo?: EeoAnswers | null, now?: Date): MappingResult {
  const answers = withoutUnfinished(saved, now ?? new Date());
  const field = inPlainWords(asked, answers);
  // Where an answer screens the application out, only the question sentence itself may be answered by rule: words in
  // the notice around it never are, and a notice without its question is the user's.
  if (!field.eeoSection && field.kind !== "file" && isScreenOut(field.label)) {
    const asked = field.kind === "checkbox" || answers.unlinked?.has(normalizeLabel(field.label)) ? null : screenedQuestion(field.label);
    const alone = asked ? mapWholeLabel({ ...field, label: asked }, answers, undefined, now) : null;
    return alone?.kind === "VALUE" && !alone.ack ? alone : unanswered(field, "UNKNOWN_QUESTION");
  }
  const whole = mapWholeLabel(field, answers, eeo, now);
  if (whole.kind !== "NEEDS_HUMAN" && whole.kind !== "SKIP") return whole;
  if (field.eeoSection || field.kind === "file" || field.kind === "checkbox" || answers.unlinked?.has(normalizeLabel(field.label))) return whole;
  // A heading with the question in its description: the same guards as a preamble, and only when it is only a heading.
  const described = field.help && isTitleLabel(field.label) && !isAgreementLabel(field.label) ? helpQuestion(field.help) : null;
  const question = finalQuestion(field.label) ?? leadingQuestion(field.label) ?? described;
  if (!question) return whole;
  const bare: FieldDescriptor = inPlainWords({ ...field, label: question }, answers);
  delete bare.help;
  const alone = mapWholeLabel(bare, answers, undefined, now);
  // Only a plain answer: nothing is agreed to on the strength of part of a label.
  return alone.kind === "VALUE" && !alone.ack ? alone : whole;
}

function mapWholeLabel(field: FieldDescriptor, answers: CandidateAnswers, eeo?: EeoAnswers | null, now?: Date): MappingResult {
  const n = normalizeLabel(field.label);

  if (field.kind === "file") {
    if (/\bcover letter\b/.test(n)) return unanswered(field, "UNSUPPORTED_FIELD");
    if (field.key === "#resume" || /\b(resume|cv|curriculum vitae)\b/.test(n)) return { kind: "FILE", which: "resume" };
    return unanswered(field, "UNSUPPORTED_FIELD"); // cover letter and other attachments are never invented
  }
  // The user said this wording is not the question it was taken for: theirs from now on.
  if (answers.unlinked?.has(n)) return unanswered(field, "NO_ANSWER");
  if (GRADUATE_BY_RE.test(n) && field.kind !== "checkbox" && !TEXT_KINDS.has(field.kind)) {
    const done = graduatesBy(field.label, answers);
    if (done !== undefined) return resolveAnswer(field, { yesNo: done });
  }
  const graduation = mapGraduationConfirmation(field, answers.educationEnd);
  if (graduation) return graduation;
  const texting = mapTexting(field, answers);
  if (texting) return texting;
  // Before the screening rules, which leave any "citizenship status" wording to the user.
  if (isWorkStatusLabel(n) && field.kind !== "checkbox" && !field.eeoSection) {
    const status = mapWorkStatus(field, n, answers);
    if (status?.kind === "VALUE") return status;
  }
  const acknowledgment = mapAcknowledgment(field, answers, now);
  if (acknowledgment) return acknowledgment;
  // An agreement by its title, or a box whose description makes writing in it one, is never an ordinary answer.
  if (isAgreementLabel(field.label) || (field.help && TEXT_KINDS.has(field.kind) && isBinding(field.help))) return unanswered(field, "UNSUPPORTED_FIELD");
  // Consent / acknowledgement boxes and anything we cannot model are the human's to tick.
  if (field.kind === "checkbox" || field.kind === "unknown") return unanswered(field, "UNSUPPORTED_FIELD");
  // A code sent to the user's email is not their email address.
  if (isOneTimeCodeLabel(field.label)) return unanswered(field, "UNSUPPORTED_FIELD");
  if (field.eeoSection || EEO_RE.test(n)) return mapEeo(field, eeo);
  if (isSpokenLanguageLabel(field.label)) return mapLanguages(field, answers.languages);
  if (isWorkStatusLabel(n)) {
    const status = mapWorkStatus(field, n, answers);
    if (status) return status;
  }
  if (LIVES_NEAR_RE.test(plainQuestion(field.label))) return livesTooFar(field.label, answers) ? resolveAnswer(field, { yesNo: false }) : unanswered(field, "NO_ANSWER");
  if (isCommuteElsewhere(field.label, answers.city)) return unanswered(field, "NO_ANSWER");
  const saved = mapSetupQuestion(field, answers);
  if (saved) return saved;

  if (mootFollowUp(field.label, answers)) return { kind: "SKIP" };

  const rule = ruleFor(n, field);
  if (!rule || notTheirs(rule.name, field)) return unanswered(field, "UNKNOWN_QUESTION");
  const ans = rule.answer(n, field, answers, now ?? new Date());
  if (!ans) return unanswered(field, "NO_ANSWER");
  return resolveAnswer(field, ans);
}

/** "If yes, please indicate visa status", when no sponsorship is needed now or later: there is nothing to say. */
export function mootFollowUp(label: string, a: CandidateAnswers): boolean {
  const n = normalizeLabel(label);
  return (
    /^if (yes|so)\b.{0,60}\bvisa (status|type|category)\b/.test(n) && !/\b(citizen|residen|permanent|current)/.test(n) &&
    a.requiresSponsorship === false && a.requiresSponsorshipFuture === false
  );
}

/** Would any rule speak about this question, even to leave it to the user? Such a question is never reclassified. */
export function rulesRecognize(f: { label: string; kind: string; required: boolean; options?: string[] | undefined }): boolean {
  if (plainWording(f.label, f.options) !== null) return true;
  const n = normalizeLabel(f.label);
  const field: FieldDescriptor = { key: "", label: f.label, kind: f.kind as FieldKind, required: f.required, ...(f.options ? { options: f.options } : {}) };
  return (
    isScreenOut(f.label) ||
    EEO_RE.test(n) ||
    classifyScreeningQuestion(f.label) !== null ||
    mapGraduationConfirmation(field, undefined) !== null ||
    isSpokenLanguageLabel(f.label) ||
    isSetupFactQuestion(f.label) ||
    isTextingQuestion(f.label) ||
    // About somebody else: never reclassified into a question about the candidate.
    isAboutAnotherParty(f.label) ||
    RULES.some((r) => r.test(n, field))
  );
}

/** Which rule speaks about this question (for the question bank), by name. */
/** "How did you hear about us?", in normalized words. */
export function isReferralSourceLabel(label: string): boolean {
  return /\bhow did you (first )?(hear|find|learn)\b|\bwhere did you (first )?(hear|find|learn)\b|\bhow you heard\b/.test(normalizeLabel(label));
}

export function ruleNameFor(asked: { label: string; kind: string; required: boolean }): string | null {
  const f = { ...asked, label: plainWording(asked.label) ?? asked.label };
  const field: FieldDescriptor = { key: "", label: f.label, kind: f.kind as FieldKind, required: f.required };
  if (isSpokenLanguageLabel(f.label)) return "spokenLanguages";
  return ruleFor(normalizeLabel(f.label), field)?.name ?? null;
}

export interface RuleChoice {
  /** The rule that holds the answer. */
  rule: string;
  /** The saved answer, then its other spellings. */
  values: string[];
  /** Set when the answer is a yes or a no. */
  yesNo?: boolean;
}

/**
 * The saved answer a rule holds for a choice field whose options it could not match (option-equivalence.ts). Null for
 * anything a rule does not answer, and for ranked picks, dates, GPA ranges, EEO and agreements.
 */
export function ruleChoice(asked: FieldDescriptor, answers: CandidateAnswers, now: Date = new Date()): RuleChoice | null {
  const field = inPlainWords(asked, answers);
  if (field.kind !== "select" && field.kind !== "radio" && field.kind !== "combobox") return null;
  const n = normalizeLabel(field.label);
  if (field.eeoSection || EEO_RE.test(n) || isOneTimeCodeLabel(field.label) || isScreenOut(field.label)) return null;
  // Left to the user on purpose: matching the wording of the options must not answer it after all.
  if (answers.unlinked?.has(n) || LIVES_NEAR_RE.test(plainQuestion(field.label)) || isCommuteElsewhere(field.label, answers.city)) return null;
  if (isTextingQuestion(field.label)) {
    const texts = textingAnswer(field.label, answers.setup?.textsOk, field.options);
    return texts === undefined ? null : { rule: "setup", values: [texts ? "Yes" : "No"], yesNo: texts };
  }
  if (mapGraduationConfirmation(field, answers.educationEnd) || mapAcknowledgment(field, answers, now)) return null;
  if (isSpokenLanguageLabel(field.label)) {
    const first = answers.languages?.[0];
    return first ? { rule: "spokenLanguages", values: [first] } : null;
  }
  const setup = setupYesNo(field, answers);
  if (setup !== undefined) return { rule: "setup", values: [setup ? "Yes" : "No"], yesNo: setup };
  const rule = ruleFor(n, field);
  const ans = rule?.answer(n, field, answers, now);
  if (!rule || !ans || notTheirs(rule.name, field)) return null;
  // The rules picked an option: whatever failed was not the wording.
  if (field.kind !== "combobox" && resolveAnswer(field, ans).kind === "VALUE") return null;
  if ("none" in ans) return null;
  if ("yesNo" in ans) return { rule: rule.name, values: [ans.yesNo ? "Yes" : "No"], yesNo: ans.yesNo };
  if (ans.pick || ans.several || ans.choose === "gpa" || ans.choose === "gpaNone" || ans.choose === "aiUsage" || ans.choose === "years" || ans.choose === "noClearance") return null;
  const yesNoText = ans.text === "Yes" ? true : ans.text === "No" ? false : undefined;
  return { rule: rule.name, values: [ans.text, ...(ans.alt ?? [])], ...(yesNoText === undefined ? {} : { yesNo: yesNoText }) };
}

/** Common US school abbreviations -> official-style names (lists like Greenhouse's spell names out). */
const SCHOOL_ABBREV: ReadonlyArray<[RegExp, string]> = [
  [/^uncw$/i, "University of North Carolina Wilmington"],
  [/^uncc$/i, "University of North Carolina Charlotte"],
  [/^uncg$/i, "University of North Carolina Greensboro"],
  [/^unca$/i, "University of North Carolina Asheville"],
  [/^unc chapel hill$|^unc-ch$|^unc$/i, "University of North Carolina at Chapel Hill"],
  [/^(nc state|ncsu|n\.c\. state)$/i, "North Carolina State University"],
  [/^ecu$/i, "East Carolina University"],
  [/^app state$/i, "Appalachian State University"],
];

/**
 * The saved school name first, then spelled-out variants: an abbreviation expanded ("UNCW", "UNC Wilmington" ->
 * "University of North Carolina Wilmington"), and "U of X" -> "University of X". Deduplicated, order kept.
 */
export function schoolCandidates(school: string): string[] {
  const s = school.trim().replace(/\s+/g, " ");
  const out: string[] = [s];
  for (const [re, full] of SCHOOL_ABBREV) if (re.test(s)) out.push(full);
  const unc = /^unc[- ](?!chapel)(.+)$/i.exec(s);
  if (unc?.[1]) out.push(`University of North Carolina ${unc[1]}`);
  if (/^unc[- ]chapel hill$/i.test(s)) out.push("University of North Carolina at Chapel Hill");
  const uOf = /^u\.? ?of (.+)$/i.exec(s);
  if (uOf?.[1]) out.push(`University of ${uOf[1]}`);
  return [...new Set(out.filter((x) => x !== ""))];
}

/** What a school list offers when the school is not on it. */
export const OTHER_SCHOOL_OPTIONS: readonly string[] = ["Other", "Other school", "Other university", "Not listed", "My school is not listed"];
/** "Other (School Not Listed)", "School not listed". */
const OTHER_SCHOOL_RE = /^(?:other )?(?:my )?(?:school|university|college|institution)(?: is)? not listed$/;

export function isOtherSchoolOption(text: string): boolean {
  const n = normalizeOptionText(text);
  return OTHER_SCHOOL_OPTIONS.some((o) => normalizeOptionText(o) === n) || OTHER_SCHOOL_RE.test(normalizeLabel(text));
}

const SCHOOL_GENERIC: ReadonlySet<string> = new Set(["university", "college", "school", "institute", "state", "of", "the", "at", "and"]);

/** The last word of a school name that is not generic: "wilmington", "duke". */
export function tellingWord(name: string): string | undefined {
  return normalizeOptionText(name)
    .split(" ")
    .filter((t) => !SCHOOL_GENERIC.has(t))
    .at(-1);
}

/** The short names of a campus whose list may not spell it out: "University of North Carolina Wilmington" -> "UNC Wilmington", "UNCW". */
export function schoolShortNames(school: string): string[] {
  const names = schoolCandidates(school);
  const spelled = names.map(normalizeOptionText);
  const campus = names.flatMap((n) => /^(?:the )?university of north carolina(?:\s*[-,\u2013]\s*|\s+at\s+|\s+)(.+)$/i.exec(n)?.[1]?.trim() ?? [])[0];
  const short = SCHOOL_ABBREV.flatMap(([re, full]) => {
    const plain = re.source.split("|")[0]!.replace(/[\^$\\()]/g, "");
    return /^[a-z]+$/.test(plain) && spelled.includes(normalizeOptionText(full)) ? [plain.toUpperCase()] : [];
  });
  return [...new Set([...(campus ? [`UNC ${campus}`] : []), ...short])].filter((n) => !spelled.includes(normalizeOptionText(n)));
}

/** Words that name the same school again, not another one: "UNC Wilmington (Main Campus)". */
const SCHOOL_EXTRA: ReadonlySet<string> = new Set(["unc", "nc", "univ", "main", "campus", "usa", "us"]);

/**
 * Is this option another school that only shares the telling word ("Wilmington University" for UNC Wilmington)? Judged
 * after mayBeSchool: it holds a name of its own, or nothing but the shared word before "University".
 */
export function isAnotherSchool(option: string, school: string): boolean {
  if (isOtherSchoolOption(option)) return false;
  const mine = new Set([...schoolCandidates(school), ...schoolShortNames(school)].flatMap((n) => normalizeOptionText(n).split(" ")));
  const words = normalizeOptionText(option).split(" ").filter(Boolean);
  const own = words.filter((w) => !SCHOOL_GENERIC.has(w) && !SCHOOL_EXTRA.has(w));
  if (own.some((w) => !mine.has(w))) return true;
  const named = [...mine].filter((w) => !SCHOOL_GENERIC.has(w) && !SCHOOL_EXTRA.has(w));
  return own.length === 1 && named.length > 1 && /^(university|college)$/.test(words.at(-1) ?? "") && !words.some((w) => SCHOOL_EXTRA.has(w));
}

/**
 * Could this option be the saved school under another spelling (an abbreviation, or its most telling word such as
 * "Wilmington")? Errs towards yes: a yes leaves the question to the human instead of answering "Other".
 */
export function mayBeSchool(option: string, school: string): boolean {
  if (isOtherSchoolOption(option)) return false;
  const wanted = schoolCandidates(school).map(normalizeOptionText);
  if (schoolCandidates(option).some((c) => wanted.includes(normalizeOptionText(c)))) return true;
  const padded = ` ${normalizeOptionText(option)} `;
  return wanted.some((w) => {
    const telling = tellingWord(w);
    return padded.includes(` ${w} `) || (telling !== undefined && padded.includes(` ${telling} `));
  });
}

// ---------- choice lists that are not yes/no or a plain spelling of the answer ----------

type DegreeLevel = "phd" | "mba" | "master" | "bachelor" | "associate";

const DEGREE_LEVEL_OPTION: Record<DegreeLevel, RegExp> = {
  phd: /\b(phd|ph d|doctor\w*)\b/,
  mba: /\bmba\b|\bbusiness administration\b/,
  master: /\bmaster\w*\b/,
  bachelor: /\b(bachelor\w*|undergraduate)\b/,
  associate: /\bassociate\w*\b/,
};

/** A degree-LEVEL list ("Undergraduate/Bachelors", "Master's", "PhD", "MBA"): the one option for this degree, or null. */
export function degreeLevelOption(degree: string, options: readonly string[]): string | null {
  const hint = degreeHints(degree)?.[0];
  if (!hint) return null;
  const name = degreeName(degree);
  const exact = name ? options.filter((o) => degreeName(o) === name) : [];
  if (exact.length > 0) return uniqueOrNull(exact);
  // An option naming another degree of the same level is not this one.
  const same = name ? options.filter((o) => degreeName(o) === undefined) : options;
  const only = (level: DegreeLevel) => uniqueOrNull(same.filter((o) => DEGREE_LEVEL_OPTION[level].test(normalizeOptionText(o))));
  if (hint.startsWith("Doctor")) return only("phd");
  if (hint.startsWith("Master of Business")) return only("mba") ?? only("master");
  if (hint.startsWith("Master")) return only("master");
  return only(hint.startsWith("Bachelor") ? "bachelor" : "associate");
}

/**
 * Sponsorship asked as a list of visa types ("OPT", "H1B", "TN", "None", "Other"). Returns undefined when the question
 * is not of that shape; "None" only when the saved answers say no sponsorship now AND in the future; else null (human).
 */
export function visaTypeNoneOption(label: string, options: readonly string[], a: CandidateAnswers): string | null | undefined {
  const n = normalizeLabel(label);
  if (!/\b(sponsor\w*|visa)\b/.test(n)) return undefined;
  const none = options.find((o) => normalizeLabel(o) === "none");
  if (none === undefined || !options.some((o) => /^(opt|cpt|h ?1 ?b|tn|[fj] ?1)\b/.test(normalizeOptionText(o)))) return undefined;
  if (/\b(without|not|unable|no need)\b/.test(n)) return null;
  return a.requiresSponsorship === false && a.requiresSponsorshipFuture === false ? none : null;
}

/** The one option of a school list that is the saved school (abbreviations expanded), else null. */
export function chooseSchoolOption(options: string[], school: string): string | null {
  for (const candidate of schoolCandidates(school)) {
    const i = chooseComboboxOption(options, candidate);
    if (i !== null) return options[i] ?? null;
  }
  // The list may be the one that abbreviates ("UNC Wilmington").
  const words = (name: string) => [...significantTokens(name)].sort().join(" ");
  const wanted = schoolCandidates(school).map(words);
  return uniqueOrNull(options.filter((o) => schoolCandidates(o).slice(1).some((c) => wanted.includes(words(c)))));
}
