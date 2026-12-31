/**
 * Questions about the user that name something: how they rate themselves in Python, whether they have worked in pharma,
 * whether they can start in September 2027. Pure. Each is saved under what it names, so one answer serves every wording
 * of the same question and never another one. The whole wording is matched, as in setup-questions.ts: a reversed,
 * bundled or conditional question, or a scale other than 1 to 5, matches nothing and is asked on its own.
 */
import { findTerm } from "./resume-terms";

export const RATING_MAX = 5;

export type NamedQuestion =
  /** `scale`: the wording says 1 to 5; else the options must. */
  | { id: "ratings"; name: string; scale: boolean }
  /** `worked`: about having worked there, which "some experience" does not show. */
  | { id: "industries"; name: string; worked: boolean }
  | { id: "startMonths"; month: string; fullTime: boolean };

// ---------- ratings ----------

const LOW = "(?:lowest|least|beginner|novice|poor|basic|weakest|very low|low)";
const HIGH = "(?:highest|most|expert|advanced|excellent|best|strongest|very high|high|most (?:proficient|experienced|skilled))";
const MEANS = "(?:=|is|being|means|meaning|-|\u2013)";
/** What the ends of the scale mean, the usual way round. Both ends named say the scale as well. */
const LEGEND = `(?: (?:with|where))?( 1 ?${MEANS} ?(?:the |a |an )?${LOW}(?: and| to| through| -)?)?(?: ${RATING_MAX} ?${MEANS} ?(?:the |a |an )?${HIGH})`;
const LEGEND_RE = new RegExp(`${LEGEND}$`);
const ONE_TO_FIVE = `1 ?(?:-|\u2013|to|through) ?${RATING_MAX}`;
const SCALE_RES = [
  new RegExp(`^(?:on|using) (?:a |the )?scale (?:of |from )?${ONE_TO_FIVE}(?:${LEGEND})? `),
  new RegExp(` (?:(?:on|using) (?:a |the )?)?(?:scale (?:of |from )?)?(?:from )?${ONE_TO_FIVE}(?: scale)?$`),
];
const SKILL = "(?:skills?|skill level|proficiency|proficiency level|level of proficiency|knowledge|expertise|comfort level|abilit(?:y|ies))";
const HOW = "(?:please )?(?:rate|(?:how )?(?:would|do) you rate|how would you rate)";
const RATING_RES: readonly RegExp[] = [
  new RegExp(`^${HOW} your (?:own |current )?${SKILL} (?:with|in|using|of) (.+)$`),
  new RegExp(`^${HOW} your (?:own |current )?(.+?) ${SKILL}$`),
  new RegExp(`^${HOW} yourself (?:in|on|with|at) (.+)$`),
];
/** Only ratings when the wording gives the scale. */
const SCALED_RES: readonly RegExp[] = [
  new RegExp(`^what is your (?:current )?${SKILL} (?:with|in|using) (.+)$`),
  new RegExp(`^(?:your )?(.+?) ${SKILL}$`),
  /^how (?:proficient|skilled|comfortable) are you (?:with|in|at|using) (.+)$/,
];
/** Not one named thing. */
const VAGUE_RE = /\b(and|or|following|each|these|those|this|that|our|your|other|any|all|above|below|overall|primary|main|strongest|first|second|third|languages?|technolog(?:y|ies)|tools?|scale|\d+)\b/;

function rating(label: string, t: string): NamedQuestion | null {
  let rest = t.replace(LEGEND_RE, "");
  let scale = LEGEND_RE.exec(t)?.[1] !== undefined;
  for (const re of SCALE_RES) {
    if (!re.test(rest)) continue;
    rest = rest.replace(re, "").trim();
    scale = true;
  }
  if (!scale) rest = t;
  const hit = [...RATING_RES, ...(scale ? SCALED_RES : [])].map((re) => re.exec(rest)?.[1]).find((x) => x !== undefined);
  const said = hit?.replace(/ (?:programming|coding)$/, "").trim();
  if (!said || said.split(" ").length > 3 || said.length > 40 || VAGUE_RE.test(said)) return null;
  // Punctuation was dropped from `t`: "Python, Java" must not read as one thing.
  const written = label.replace(/\s+/g, " ").toLowerCase().indexOf(said);
  if (written < 0) return null;
  const name = findTerm(said)?.name ?? label.replace(/\s+/g, " ").slice(written, written + said.length);
  return { id: "ratings", name, scale };
}

/** Which option is `level`, when the options are 1 to 5 and nothing else, the usual way round. */
export function ratingIndex(options: readonly string[], level: number): number | null {
  const real = options.flatMap((o, i) => (/^\s*(?:$|select\b|choose\b|please\b|-+\s*$)/i.test(o) ? [] : [{ i, text: o.toLowerCase().trim() }]));
  if (real.length !== RATING_MAX) return null;
  const at = real.map((o) => ({ i: o.i, text: o.text, n: Number(/^([1-5])(?![\d.%+])(?!\s*(?:-|\u2013|to|\+|or)\s*\d)(?!\s*\+?\s*(?:years?|yrs?|months?)\b)/.exec(o.text)?.[1]) }));
  if (new Set(at.map((o) => o.n)).size !== RATING_MAX || at.some((o) => Number.isNaN(o.n))) return null;
  const words = (n: number) => at.find((o) => o.n === n)!.text;
  if (/\b(expert|advanced|highest|excellent|best|strong\w*|most)\b/.test(words(1)) || /\b(beginner|novice|lowest|none|no|poor|basic|weak\w*|least)\b/.test(words(RATING_MAX))) return null;
  return at.find((o) => o.n === level)?.i ?? null;
}

// ---------- industries ----------

/** A closed list, so an industry is never taken for a technology. The pattern matches the whole name. */
const INDUSTRIES: ReadonlyArray<readonly [name: string, wording: string]> = [
  ["pharmaceutical", "pharma(?:ceuticals?)?"],
  ["life sciences", "life sciences?"],
  ["biotech", "bio ?-?tech(?:nology)?"],
  ["healthcare", "health ?-?care"],
  ["medical device", "medical devices?"],
  ["financial services", "financial services"],
  ["fintech", "fin ?-?tech"],
  ["banking", "banking"],
  ["insurance", "insurance"],
  ["mortgage", "mortgage(?: lending)?"],
  ["real estate", "real estate"],
  ["construction", "construction"],
  ["manufacturing", "manufacturing"],
  ["automotive", "automotive"],
  ["aerospace", "aerospace"],
  ["defense", "defen[sc]e"],
  ["energy", "energy"],
  ["oil and gas", "oil (?:and|&) gas"],
  ["utilities", "utilities"],
  ["retail", "retail"],
  ["e-commerce", "e ?-?commerce"],
  ["logistics", "logistics"],
  ["hospitality", "hospitality"],
  ["education", "education"],
  ["legal", "legal"],
  ["gaming", "gaming"],
  ["telecom", "telecom(?:munications?)?"],
];
const FIELD = "(?: (?:industry|sector|space|field|domain|vertical))?";
const BEFORE = "(?: before| previously| in the past)?";

function industry(t: string): NamedQuestion | null {
  for (const [name, wording] of INDUSTRIES) {
    const the = `(?:the |a |an )?${wording}${FIELD}`;
    const had = `(?:do you (?:currently )?have|have you had) (?:any )?(?:prior |previous |past )?`;
    const experience = new RegExp(`^${had}(work |working |professional |job )?experience (?:(working )?(?:in|within|with) )${the}${BEFORE}$`).exec(t);
    if (experience) return { id: "industries", name, worked: Boolean(experience[1] ?? experience[2]) };
    const short = new RegExp(`^${had}${wording}${FIELD} (work |working |professional )?experience$`).exec(t);
    if (short) return { id: "industries", name, worked: Boolean(short[1]) };
    if (new RegExp(`^have you (?:ever |previously )?worked (?:in|within) ${the}${BEFORE}$`).test(t)) return { id: "industries", name, worked: true };
  }
  return null;
}

/** The saved name for what the user typed on /setup: "Pharma" is "pharmaceutical". */
export function industryName(typed: string): string {
  const t = typed.toLowerCase().trim();
  return INDUSTRIES.find(([, wording]) => new RegExp(`^${wording}${FIELD}$`).test(t))?.[0] ?? t;
}

// ---------- starting in a named month ----------

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const FULL = "(?:(?:on )?(?:a )?full[- ]time(?: basis)?)";
const JOB = "(?:work|working|employment|position|role|job)";
const START_IN_RE = new RegExp(
  `^(?:are|will|would|can|could) you (?:be )?(?:currently )?(?:(?:able|available|willing|ready)(?: and (?:able|available|willing|ready))? )?(?:to |for )?` +
    `(?:(?:start|begin|join|commence|starting|beginning)(?: ${JOB})?|(?=${FULL}))((?: |^)?${FULL})?(?: ${JOB})?( ${FULL})?(?: with us)? (?:(?:starting |beginning )?in|starting|beginning) (${MONTHS.join("|")})(?: of)? (20\\d{2})$`,
);

function startMonth(t: string): NamedQuestion | null {
  const m = START_IN_RE.exec(t);
  if (!m) return null;
  return { id: "startMonths", month: `${m[4]}-${String(MONTHS.indexOf(m[3]!) + 1).padStart(2, "0")}`, fullTime: Boolean(m[1] ?? m[2]) };
}

/** "2027-09" -> "September 2027". */
export function monthName(month: string): string {
  const name = MONTHS[Number(month.slice(5, 7)) - 1] ?? "";
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${month.slice(0, 4)}`;
}

/** "September 2027" or "2027-09" -> "2027-09"; null when it is no month. */
export function monthOf(typed: string): string | null {
  const t = typed.trim().toLowerCase();
  if (/^20\d{2}-(0[1-9]|1[0-2])$/.test(t)) return t;
  const m = /^([a-z]{3,9})\.? (20\d{2})$/.exec(t);
  const at = m ? MONTHS.findIndex((x) => x === m[1] || x.slice(0, 3) === m[1] || (m[1] === "sept" && x === "september")) : -1;
  return m && at >= 0 ? `${m[2]}-${String(at + 1).padStart(2, "0")}` : null;
}

// ---------- all of them ----------

/** `t` is setupText(label): lowercase, commas and brackets gone, no closing mark. */
export function namedQuestion(label: string, t: string): NamedQuestion | null {
  return rating(label, t) ?? industry(t) ?? startMonth(t);
}

/** One question per thing named, whatever the wording. */
export const namedKey = (q: NamedQuestion): string =>
  q.id === "startMonths" ? `${q.id}:${q.month}${q.fullTime ? ":full" : ""}` : `${q.id}:${q.name.toLowerCase()}`;

/** The question in the user's own terms. */
export function namedTitle(q: NamedQuestion): string {
  if (q.id === "ratings") return `How do you rate your ${q.name}, from 1 to ${RATING_MAX}?`;
  if (q.id === "startMonths") return `Can you start${q.fullTime ? " full time" : ""} in ${monthName(q.month)}?`;
  return `Do you have any experience in the ${q.name} industry?`;
}
