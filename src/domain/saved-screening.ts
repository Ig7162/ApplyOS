/**
 * Questions answered only from the user's one-time saved answers: citizenship, export control, past H-1B status,
 * non-compete agreements, "keep me in mind" opt-ins and "have you applied before". Pure: says which question it is.
 * Never put to the model, never guessed.
 */

import { isExportStatusLabel, isWorkStatusLabel } from "./work-status";
import { countriesNamed } from "./countries";
import { finalQuestion } from "./preamble";

export type ScreeningQuestion =
  /** `combined`: also accepts permanent residents and the like, so only a "yes" can be given. */
  | { topic: "usCitizen"; combined: boolean }
  | { topic: "citizenshipCountry" }
  /** "Since your most recent citizenship, did you become a permanent resident elsewhere?" */
  | { topic: "laterResidency" }
  /** "Country of citizenship or permanent residence, whichever was obtained last" (export licensing). */
  | { topic: "latestStatusCountry" }
  | { topic: "restrictedCountries"; countries: string[]; residency: boolean }
  /** About citizenship or export control, but no saved answer settles it. */
  | { topic: "legalStatus" }
  | { topic: "heldH1B"; current: boolean }
  | { topic: "nonCompete" }
  | { topic: "futureOpportunities" }
  | { topic: "previouslyApplied"; company: string };

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

const US = "(?:u s a|u s|usa|us|united states|american)";
const US_CITIZEN_RES = [
  new RegExp(`^are you (?:currently )?(?:a |an )?${US} citizen\\b`),
  new RegExp(`^are you (?:currently )?(?:a )?citizen of the ${US}(?: of america)?\\b`),
  new RegExp(`^do you (?:currently )?(?:hold|have|possess) ${US} citizenship\\b`),
];
const WIDER_STATUS_RE = /\b(permanent resident|green card|u s person|us person|national|asylee|refugee)\b/;
/** What may follow the question without changing it: why it is asked. */
const REASON_TAIL_RE = /^(?:$|(?:(?:as )?required|for|due to|in order|as (?:this|the)|(?:this|the) (?:role|position|job) requires)\b.*)/;
const OWN_CLEARANCE_RE = /\b(with|and) (an? )?(active|current|existing)\b|\b(do|have) you\b/;

// Whole wordings only (normalized text): anything added, reversed or negated stays the user's.
const LATER_RESIDENCY_RE =
  /^since (?:obtaining|acquiring|receiving|getting) your (?:most recent|latest|current) citizenship (?:did|have) you (?:(?:afterwards?|subsequently|since|then|later) )?(?:become|became) a (?:legal )?permanent resident (?:in|of) (?:any )?(?:other|another) countr(?:y|ies)(?: or region| region)?$/;
const LATEST_STATUS_COUNTRY_RE =
  /^(?:for (?:the )?(?:sole )?purposes? of (?:determining )?(?:any )?export (?:control|licensing|license)(?: requirements| purposes| compliance)? )?(?:please )?(?:(?:provide|select|indicate|list|state|enter|specify) )?(?:your )?country(?: or region)? of (?:your )?(?:citizenship|nationality) or (?:legal )?permanent residen(?:ce|cy) whichever (?:was |you )?(?:obtained|acquired|received) (?:last|most recently)$/;

const COUNTRY_QUESTION_RE =
  /\b(which|what) (country|countries)( or region| region| and region)?\b.*\b(citizen\w*|nationality)\b|^(country|countries)( or region| region)? of (your )?(citizenship|nationality)\b|^citizenship( country)?$/;
const OTHER_CITIZENSHIP_RE = /\b(since|other than|additional|second|dual|previous|former|born|birth|most recent|except|outside)\b/;
const LISTED_ASK_RE = /\b(citizens?|citizenship|nationals?|nationality|permanent residents?|residents?)\b.*\b(of|in|from)\b|\b(of|in|from)\b.*\b(citizens?|citizenship|nationals?)\b/;
const SANCTIONED: ReadonlySet<string> = new Set(["Cuba", "Iran", "North Korea", "Syria", "Russia", "Belarus", "China", "Venezuela"]);
const LEGAL_STATUS_RE = /\b(citizen\w*|export control\w*|itar|u s person|embargo\w*|sanctioned countr\w+)\b/;

const H1B_RE = /\bh ?1 ?b\b/;
const H1B_HELD_RE = /\b(held|hold|holding|had|have you|approved|petition|in h ?1 ?b status)\b/;
const H1B_FUTURE_RE = /\b(sponsor\w*|require|need|will you|transfer)\b/;

const NON_COMPETE_RE = /\bnon ?compet(e|ition|ing)\b|\brestrictive covenants?\b/;
const NON_COMPETE_ASK_RE = /^(are|do|have)\b|\b(are you|do you have|have you signed)\b/;
const REVERSED_RE = /\b(you are|i am) not\b|^are you not\b|\bfree (of|from)\b/;

const FUTURE_RE =
  /\b(consider\w*|contact\w*|keep|retain\w*)\b.{0,80}\b(future|other) (job |career |employment )?(opportunit\w+|openings?|positions?|roles?)\b|\btalent (community|pool|network)\b|\bstay connected\b|\bstatus updates\b.*\bfuture\b/;
/** Bundled with something else, or a marketing consent: not what the user opted into. */
const FUTURE_NOT_RE = /\b(privacy|terms|arbitration|sms|text messages?|whatsapp|marketing|promotion\w*|background|why|describe|tell us|interested in)\b/;

const APPLIED_COMPANY = "[A-Z0-9][\\w&.'’-]*(?: [A-Z0-9&][\\w&.'’-]*){0,3}?";
const APPLIED_GROUP =
  "(?:,? (?:or|and) (?:any (?:of )?)?(?:its |their |\\k<company>(?:['’]s)? )?(?:subsidiar\\w+|affiliate\\w*|parent compan\\w+)(?: (?:or|and) (?:its |their )?(?:subsidiar\\w+|affiliate\\w*))?)?";
const APPLIED_RE = new RegExp(
  `^(?:[Hh]ave|[Dd]id) you (?:(?:ever|previously|already) )*(?:applied|apply|submitted an application) ` +
    `(?:before )?(?:(?:for|to) (?:a |an |any )?(?:previous )?(?:job|role|position|opening)s? (?:at|with) |(?:to|at|with|for) )` +
    `(?<company>${APPLIED_COMPANY})${APPLIED_GROUP}(?: (?:before|previously|in the past))?(?: ?\\([^)]*\\))? ?\\??(?: ?\\([^)]*\\))? ?[*\u2731]?$`,
  "u",
);
const NOT_A_NAME_RE = /^(this|that|our|the|us|any|an?|one|here)\b|\b(role|position|job|company)$/i;

const US_PERSON_RE = /(?:^|[.?!:]\s+)are you (?:currently )?(?:a |an )?(?:us|u s|united states) person\b(.*)$/;
/** After the question: nothing, or its definition. Anything else is another question riding along. */
const DEFINITION_RE = /^\s*(?:$|[?.*]|\(|,?\s*(?:as defined|defined|meaning|that is|i\.?e\b|which (?:is|means|includes)))/;
const US_PERSON_UNCLEAR_RE =
  /\b(not|nor|other than|except|neither|unable|without|non|clearance|sponsor\w*|visa)\b|\b(and|or) (are|do|can|will|have) you\b|\b(do|have|can|will) you\b|\b(and|or) (able|willing|eligible|currently)\b/;

/**
 * "Are you a U.S. Person, meaning a U.S. citizen, ... or asylee?": a citizen is one, so a saved "yes" answers it. A
 * "no" never does: the other statuses are not known. Null when the label does not ask it plainly.
 */
function isUsPersonWithCitizens(label: string): boolean {
  const text = label.toLowerCase().replace(/\bu\.\s?s\.(?:\s?a\.)?/g, "us").replace(/\s+/g, " ").trim();
  const tail = US_PERSON_RE.exec(text)?.[1];
  return tail !== undefined && DEFINITION_RE.test(tail) && /\bcitizens?\b/.test(tail) && !US_PERSON_UNCLEAR_RE.test(text) && countriesNamed(label).every((c) => c === "United States");
}

/** "This role may need a clearance, which only citizens can hold. Are you a U.S. citizen?": only the plain question counts; a "U.S. person" one stays the user's. */
function citizenAfterReason(label: string): ScreeningQuestion | null {
  const question = finalQuestion(label, true);
  const asked = question ? classifyCitizenship(question) : null;
  return asked?.topic === "usCitizen" && !asked.combined ? asked : null;
}

function classifyCitizenship(label: string): ScreeningQuestion | null {
  const reasoned = citizenAfterReason(label);
  if (reasoned) return reasoned;
  if (isUsPersonWithCitizens(label)) return { topic: "usCitizen", combined: true };
  if (LATER_RESIDENCY_RE.test(norm(label))) return { topic: "laterResidency" };
  if (LATEST_STATUS_COUNTRY_RE.test(norm(label))) return { topic: "latestStatusCountry" };
  const stripped = norm(label.replace(/\([^)]*\)/g, " "));
  const full = norm(label);
  const named = countriesNamed(label).filter((c) => c !== "United States");
  const restricted = named.some((c) => SANCTIONED.has(c));

  if (restricted && LISTED_ASK_RE.test(full)) {
    const ambiguous = REVERSED_RE.test(full) || /\bnot (a |an )?(citizen|national|resident)|\b(other than|except|outside|born|since)\b/.test(full);
    const alsoUs = US_CITIZEN_RES.some((re) => re.test(stripped));
    if (ambiguous || alsoUs || !/^(are|do) you\b|\b(are you|do you (hold|have))\b/.test(full)) return { topic: "legalStatus" };
    return { topic: "restrictedCountries", countries: named, residency: /\b(residen\w*|reside|located)\b/.test(full) };
  }

  for (const re of US_CITIZEN_RES) {
    const m = re.exec(stripped);
    if (!m) continue;
    const parens = (label.match(/\([^)]*\)/g) ?? []).map(norm).join(" ");
    const tail = stripped.slice(m[0].length).trim();
    if (/\bnot\b/.test(parens) || OWN_CLEARANCE_RE.test(tail)) return { topic: "legalStatus" };
    if (/^or\b/.test(tail)) return WIDER_STATUS_RE.test(tail) ? { topic: "usCitizen", combined: true } : { topic: "legalStatus" };
    if (!REASON_TAIL_RE.test(tail)) return { topic: "legalStatus" };
    return { topic: "usCitizen", combined: WIDER_STATUS_RE.test(parens) || /\bor\b/.test(parens) && WIDER_STATUS_RE.test(tail) };
  }

  if (COUNTRY_QUESTION_RE.test(stripped) && !OTHER_CITIZENSHIP_RE.test(full)) return { topic: "citizenshipCountry" };
  return LEGAL_STATUS_RE.test(full) ? { topic: "legalStatus" } : null;
}

/** "HISTORY WITH ACME - Have you ...": a heading in capitals run into the question under it. */
const HEADING_RE = /^[A-Z][A-Z0-9 .&/'-]{4,50}[A-Z.]\s*(?:[-:\u2013\u2014]\s*)(?=[A-Z][a-z])/;

export function classifyScreeningQuestion(asked: string): ScreeningQuestion | null {
  const label = asked.replace(HEADING_RE, "");
  const n = norm(label);
  if (H1B_RE.test(n)) return H1B_HELD_RE.test(n) && !H1B_FUTURE_RE.test(n) ? { topic: "heldH1B", current: /\b(currently|now)\b/.test(n) } : null;
  if (NON_COMPETE_RE.test(n)) return NON_COMPETE_ASK_RE.test(n) && !REVERSED_RE.test(n) ? { topic: "nonCompete" } : null;
  const applied = APPLIED_RE.exec(label.replace(/\s+/g, " ").trim())?.groups?.company?.replace(/[.'’]+$/, "");
  if (applied) return NOT_A_NAME_RE.test(applied) ? null : { topic: "previouslyApplied", company: applied };
  if (FUTURE_RE.test(n) && !FUTURE_NOT_RE.test(n)) return { topic: "futureOpportunities" };
  return classifyCitizenship(label);
}

/** Answers that may not appear in a run report or be sent to a model: citizenship, export control, visa history, non-competes. */
export function isPrivateScreeningLabel(label: string): boolean {
  const n = norm(label);
  if (H1B_RE.test(n) || NON_COMPETE_RE.test(n) || LEGAL_STATUS_RE.test(n) || /\bclearance\b/.test(n) || isWorkStatusLabel(n) || isExportStatusLabel(n) || /\b(visa|immigration) status\b/.test(n)) return true;
  const q = classifyScreeningQuestion(label);
  return q?.topic === "restrictedCountries" || q?.topic === "citizenshipCountry";
}
