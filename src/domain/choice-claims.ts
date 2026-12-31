import type { DraftEvidence } from "./draft-claims";
import { degreeLevel, unsupportedCircumstance } from "./draft-circumstances";
import { isSupported, normalizeText, termsIn } from "./resume-terms";

/**
 * What a model picked from a list, or a "Yes" or "No" it typed, held against the candidate's own data. Pure. A pick is a
 * claim like any drafted sentence: a "Yes" to an experience, a number of years or a degree needs data showing it, and so
 * does a "No" (the data being silent is not the candidate saying no). What the data cannot show either way, such as being
 * willing to do something, is kept and marked for the user to check. Patterns, not proof.
 */

export type ChoiceVerdict = { kind: "KEEP"; values: string[]; check: boolean } | { kind: "REFUSE" };

const REFUSE: ChoiceVerdict = { kind: "REFUSE" };

/** A question about what the candidate has done, knows or holds. */
const PAST_RE =
  /\b(experience[ds]?|proficien\w*|familiar\w*|knowledge(able)?|skill(s|ed)?|expertise|fluent|background (in|with)|(have|has|had) (you )?(ever )?(worked|used|built|led|managed|written|developed|deployed|shipped|designed|maintained|completed|published|contributed|taken|studied|earned|received|obtained)|worked (with|on|in)|coursework|certifi(ed|cations?)|licen[sc]ed?|degree|diploma|bachelor\S*|master'?s|ph\.?d|graduated?|years?)\b/i;
/** What the candidate would do: no resume shows it. */
const WILLING_RE = /\b(willing|comfortable|open to|able to|available|interested|excited|happy|prefer\w*|would you|will you|can you|could you)\b/i;
/** The candidate's standing with the law or the employer: never a model's, whatever the question said. */
const STANDING_OPTION_RE = /\b(u\.?\s?s\.? (person|citizen)|citizens?|citizenship|permanent resident|green card|visa (holder|status)|clearance|h-?1b|protected individual)\b/i;
/** How good someone is at something, or that they have none of it: the candidate's own word. */
const LEVEL_OPTION_RE = /\b(no(ne)? (prior |previous )?(experience|knowledge|exposure)|never (used|worked|done)|not (familiar|experienced|proficient)|beginner|novice|basic|elementary|intermediate|advanced|expert|proficient|fluent|competent|mastery|some experience|extensive|strong)\b/i;
const NONE_OPTION_RE = /^(none( of (the|these) (above|options))?|n\/?a|not applicable|no(ne)?)\W*$/i;
const YES_RE = /^(yes|y|yep|yeah|true)\b/i;
const NO_RE = /^(no|n|nope|false)\b/i;
const EXPECTED_RE = /\b(or (are )?(you )?(currently )?(expect\w*|pursu\w*|working toward\w*|enrolled|in progress|complet\w*)|expect(ed)? to|currently (pursuing|enrolled|working))\b/i;

const ASKED_YEARS_RE = /(\d{1,2})\s*(?:\+|-|\u2013|to\b|or more\b)?\s*\d{0,2}\s*\+?\s*(?:years?|yrs?)\b/i;
const OPTION_YEARS_RE = /\b(\d{1,2})\s*(?:\+|-|\u2013|to\b|or more\b)?\s*\d{0,2}\s*\+?\s*(?:years?|yrs?)\b|^\s*(?:more than |over |at least |less than |under |<|>)?\s*\d{1,2}\s*(?:\+|(?:-|\u2013|to)\s*\d{1,2})?\s*$/i;

/** Words of a question that say nothing about its subject. */
const FILLER: ReadonlySet<string> = new Set(
  ("do does did you your have has had ever any a an the of in with on for to and or at as is are was were be been by from this that these those it its what which how much many " +
    "experience experienced experiences knowledge knowledgeable familiar familiarity proficient proficiency skill skills skilled expertise background worked working work used using use built building " +
    "professional professionally prior previous previously before past relevant related direct strong solid some least minimum more than year years yrs yr plus hands-on practical demonstrated proven role roles position job jobs " +
    "currently current please select describe level if yes no not we our us environment environments setting industry field area degree about can will would could such e.g i.e etc other similar including").split(" "),
);

export interface JudgedQuestion {
  label: string;
  options?: readonly string[] | undefined;
  multi?: boolean | undefined;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The question without the employer's and the role's own names, which are named and not claimed. */
function subjectOf(label: string, job: { company: string; title: string }): string {
  let text = normalizeText(label);
  for (const name of [job.title, job.company]) if (name.trim()) text = text.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRe(normalizeText(name.trim()))}(?![A-Za-z0-9])`, "gi"), " ");
  return text;
}

type Shown = "SHOWN" | "NOT_SHOWN";

/** Whether the candidate's data shows the experience, years or degree a question asks about. */
function shown(label: string, evidence: DraftEvidence, job: { company: string; title: string }): Shown {
  const subject = subjectOf(label, job);
  const years = Number(ASKED_YEARS_RE.exec(subject)?.[1] ?? 0);
  const terms = termsIn(subject);
  if (years > 0) {
    // Whole years worked; years with one named technology are nowhere in the data.
    if (terms.length > 0 || evidence.months === null || evidence.months === undefined || evidence.months < years * 12) return "NOT_SHOWN";
  }
  const degree = degreeLevel(subject.replace(/\bbachelor\b/gi, "bachelor's"));
  if (degree || /\b(degree|graduated?|diploma)\b/i.test(subject)) {
    const expected = EXPECTED_RE.test(subject);
    return evidence.studies.some((s) => (s.done || expected) && (degree === null || s.level === degree)) ? "SHOWN" : "NOT_SHOWN";
  }
  if (terms.length > 0) {
    // "Python, Go or Java" needs one of them; "Python and Go" needs both.
    const any = /\bor\b|\/|\be\.g\b|\bsuch as\b|\blike\b/i.test(subject);
    const backed = terms.filter((t) => isSupported(t, evidence.all));
    return (any ? backed.length > 0 : backed.length === terms.length) ? "SHOWN" : "NOT_SHOWN";
  }
  const words = subject.toLowerCase().split(/[^a-z0-9+#-]+/).filter((w) => w.length > 2 && !FILLER.has(w) && !/^\d+$/.test(w));
  if (words.length === 0) return years > 0 ? "SHOWN" : "NOT_SHOWN";
  const own = ` ${evidence.all.toLowerCase().replace(/[^a-z0-9+#-]+/g, " ")} `;
  // "APIs" is "API".
  const stem = (w: string) => (w.length > 5 ? w.replace(/(ing|ed|ions?|s)$/, "") : w.length === 4 ? w.replace(/([^s])s$/, "$1") : w);
  return words.every((w) => own.includes(` ${stem(w)}`)) ? "SHOWN" : "NOT_SHOWN";
}

/** "Yes" or "No" to a question: kept, kept and marked, or refused. */
function judgeYesNo(yes: boolean, label: string, evidence: DraftEvidence, job: { company: string; title: string }): "KEEP" | "CHECK" | "REFUSE" {
  // "Are you willing to work with Kubernetes?" is about willingness, even where it names an experience.
  if (WILLING_RE.test(label) && !/\b(do|did|have|has) you\b[^?]*\b(experience|worked|used|degree|years?)\b/i.test(label)) return "CHECK";
  if (!PAST_RE.test(label)) return "CHECK";
  const seen = shown(label, evidence, job) === "SHOWN";
  return yes === seen && yes ? "KEEP" : "REFUSE";
}

/** The options a model chose, against the candidate's data. In a "choose all" list only the unbacked ones are dropped. */
export function judgeChoice(q: JudgedQuestion, chosen: readonly string[], evidence: DraftEvidence, job: { company: string; title: string }): ChoiceVerdict {
  if (chosen.length === 0 || chosen.some((o) => STANDING_OPTION_RE.test(o))) return REFUSE;
  const only = chosen.length === 1 ? chosen[0]!.trim() : null;
  const answersYesNo = (q.options ?? []).length > 0 && (q.options ?? []).some((o) => YES_RE.test(o.trim())) && (q.options ?? []).some((o) => NO_RE.test(o.trim()));
  if (only !== null && answersYesNo && (YES_RE.test(only) || NO_RE.test(only))) {
    // What a "Yes, ..." goes on to say is claimed as well.
    if (YES_RE.test(only) && termsIn(subjectOf(only, job)).some((t) => !isSupported(t, evidence.all))) return REFUSE;
    const verdict = judgeYesNo(YES_RE.test(only), q.label, evidence, job);
    return verdict === "REFUSE" ? REFUSE : { kind: "KEEP", values: [...chosen], check: verdict === "CHECK" };
  }
  const past = PAST_RE.test(q.label);
  if (only !== null && NONE_OPTION_RE.test(only)) {
    // "None" while the list names something the candidate has.
    const has = (q.options ?? []).some((o) => termsIn(o).some((t) => isSupported(t, evidence.all)));
    return has || past ? REFUSE : { kind: "KEEP", values: [...chosen], check: true };
  }
  const years = past || /\bhow (long|many)\b/i.test(q.label);
  const kept = chosen.filter((o) => {
    if (LEVEL_OPTION_RE.test(o) && (past || /\b(level|rate|rating|describe)\b/i.test(q.label))) return false;
    if (years && OPTION_YEARS_RE.test(o)) return false;
    // "I've built production-grade APIs" is a sentence about the candidate, as much as a drafted one.
    if (/^i\b/i.test(o.trim()) && unsupportedCircumstance(normalizeText(o), evidence.own)) return false;
    return !termsIn(subjectOf(o, job)).some((t) => !isSupported(t, evidence.all));
  });
  if (kept.length === 0 || (!q.multi && kept.length !== chosen.length)) return REFUSE;
  return { kind: "KEEP", values: kept, check: kept.length !== chosen.length };
}

/** A typed answer that opens with "Yes" or "No"; null when it does not. */
export function judgeTypedYesNo(label: string, text: string, evidence: DraftEvidence, job: { company: string; title: string }): "KEEP" | "CHECK" | "REFUSE" | null {
  const said = /^\W*(yes|no)\b(?=\s*(?:$|[.,;:!\u2013\u2014-]))/i.exec(text)?.[1]?.toLowerCase();
  return said === undefined ? null : judgeYesNo(said === "yes", label, evidence, job);
}
