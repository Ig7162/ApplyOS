import { isReferralSourceLabel, normalizeLabel } from "./form-field-mapping";

/**
 * Follow-up questions ("If yes, ...", "Please specify") belong to the question before them. Pure. A follow-up is never
 * answered by the model, a learned answer, the intent classifier or the equivalence picker; a rule may answer its own
 * question only once the parent's answer in this form meets the condition.
 */

export type Condition = { on: "yes" | "no" | "other" } | { on: "value"; value: string; negated: boolean } | { on: "unclear" };

const LEAD = /^(if (yes|so|not|no|other|others|applicable)\b|if (you|your)\b.{0,40}\b(answer(ed)?|select(ed)?|ch(ose|osen|oose)|check(ed)?|said|indicated|pick(ed)?|mark(ed)?)\b|if the answer\b)/;
/** "Please specify" on its own, or pointing back; "Please specify your expected salary" is a question of its own. */
const BARE_ASK = /^(please )?(specify|explain|elaborate|describe|provide (more |further |additional )?(details|information|context))( (here|below|above|further|if (yes|so|no|not|other|applicable)\b.*|your (answer|response|selection)|why|if you (answered|selected|chose)\b.*))?$|^(if )?other( please (specify|explain))?$|^please (specify|explain|elaborate) other$/;
/** Only a follow-up when it sits under a yes/no question. */
const BARE_DETAIL = /^(details?|explanation|when|where|who|which( one| ones| company| companies)?|how long|what (company|team|role)|name of (the )?(company|employer|person))$/;

/** The condition a follow-up's own words put on its parent; null when the label is not a follow-up. */
/** 'If you selected "Other" above': the answer it names, in straight or curly quotes. */
const QUOTED_RE = /\b(?:answer(?:ed)?|select(?:ed)?|ch(?:ose|osen|oose)|check(?:ed)?|pick(?:ed)?|mark(?:ed)?|said|indicated)\b (not )?(?:the )?(?:option )?["“‘']([^"”’']{1,60})["”’']/i;

/** "If Citizenship Status Other, please explain", "If (f) Other, please specify": the unquoted choice is Other. */
const NAMED_OTHER_RE = /^if (?!there\b|any\b|you\b)(?:\w+ ){0,4}?other (?:(?:is )?(?:selected|chosen|checked) )?(?:please )?(?:explain|specify|describe|elaborate)\b/;

export function followUpCondition(label: string): Condition | null {
  const n = normalizeLabel(label);
  if (NAMED_OTHER_RE.test(n)) return { on: "other" };
  if (BARE_ASK.test(n)) return /\bother\b/.test(n) ? { on: "other" } : /\bif (yes|so)\b/.test(n) ? { on: "yes" } : /\bif (no|not)\b/.test(n) ? { on: "no" } : { on: "unclear" };
  if (!LEAD.test(n)) return null;
  if (/^if (yes|so)\b/.test(n)) return { on: "yes" };
  if (/^if (not|no)\b(?! (longer|later|sooner))/.test(n)) return { on: "no" };
  if (/^if others?\b/.test(n)) return { on: "other" };
  if (/^if applicable\b/.test(n)) return { on: "unclear" };
  const quoted = QUOTED_RE.exec(label);
  if (quoted) {
    const word = normalizeLabel(quoted[2] ?? "");
    if (word) return word === "yes" || word === "no" || word === "other" ? (quoted[1] ? { on: "value", value: word, negated: true } : { on: word }) : { on: "value", value: word, negated: quoted[1] !== undefined };
  }
  // "If you answered X ..." / "If your answer is not 'Yes' ..."
  const m = /\b(?:answer(?:ed)?(?: is| was)?|select(?:ed)?|ch(?:ose|osen|oose)|check(?:ed)?|said|indicated|pick(?:ed)?|mark(?:ed)?) (not )?(anything (?:other than|but) |other than )?(yes|no|other)\b/.exec(n);
  if (!m) return { on: "unclear" };
  const negated = m[1] !== undefined || m[2] !== undefined || /\b(did not|didn t|have not|haven t|do not|don t)\b.{0,12}\b(answer|select|choose|check|pick|mark|say|indicate)/.test(n);
  const word = m[3] as "yes" | "no" | "other";
  return negated ? { on: "value", value: word, negated: true } : { on: word };
}

export const isFollowUpLabel = (label: string): boolean => followUpCondition(label) !== null;

export interface FollowUpField {
  label: string;
  kind: string;
  options?: readonly string[] | undefined;
  eeoSection?: boolean | undefined;
}

const isYesNo = (f: FollowUpField): boolean =>
  f.kind === "yesno" || (f.options !== undefined && f.options.some((o) => /^yes\b/i.test(o.trim())) && f.options.some((o) => /^no\b/i.test(o.trim())));
export const isOtherOption = (o: string): boolean => /^(?:\(?[a-h][).]\s*)?others?\b|\(please (specify|describe)\)|\bnot listed\b|\bself[- ]describe\b/i.test(o.trim());

const CHOICE_KINDS = new Set(["select", "radio", "combobox", "checkbox", "checkboxes"]);
const ABOUT_OTHER_RE = /\bother\b.*\b(specify|explain|elaborate|describe|tell us)\b|\b(specify|explain|elaborate|describe)\b.*\bother\b|\bif\b.{0,30}\bother\b/;

function isSourceOtherBox(child: FollowUpField, above: FollowUpField | undefined): boolean {
  if (!above || !CHOICE_KINDS.has(above.kind) || !isReferralSourceLabel(above.label)) return false;
  return (child.kind === "text" || child.kind === "textarea") && !child.options && ABOUT_OTHER_RE.test(normalizeLabel(child.label));
}

export interface FollowUp {
  condition: Condition;
  /** Where the parent is in the same list; -1 when there is none. */
  parent: number;
}

/** The follow-up at `index`, with the question it belongs to (follow-ups in a row share one). Null = its own question. */
export function followUpAt(fields: readonly FollowUpField[], index: number): FollowUp | null {
  const child = fields[index];
  if (!child) return null;
  let parent = index - 1;
  while (parent >= 0 && followUpCondition(fields[parent]!.label) !== null) parent -= 1;
  let condition = followUpCondition(child.label);
  // A box under the "how did you hear" list that is about its Other, however the site words it.
  if ((!condition || condition.on === "unclear") && isSourceOtherBox(child, fields[parent])) condition = { on: "other" };
  if (!condition) {
    const above = fields[parent];
    if (!above || !isYesNo(above) || !BARE_DETAIL.test(normalizeLabel(child.label))) return null;
    condition = { on: "unclear" };
  }
  // "Please specify" under a list that offers Other is about that choice.
  if (condition.on === "unclear" && BARE_ASK.test(normalizeLabel(child.label)) && fields[parent]?.options?.some(isOtherOption)) condition = { on: "other" };
  return { condition, parent };
}

export type Gate = "MET" | "UNMET" | "UNKNOWN";

/** Whether the parent's current answer (the option texts or the text it holds) meets the condition. */
export function followUpGate(condition: Condition, parent: FollowUpField | undefined, answer: readonly string[] | null | undefined): Gate {
  const given = (answer ?? []).map((a) => a.trim()).filter(Boolean);
  if (!parent || parent.eeoSection || given.length === 0 || condition.on === "unclear") return "UNKNOWN";
  if (condition.on === "other") return given.some(isOtherOption) ? "MET" : "UNMET";
  if (parent.kind === "checkbox") return condition.on === "yes" ? "MET" : "UNKNOWN";
  const yes = given.length === 1 && /^yes\b/i.test(given[0]!);
  const no = given.length === 1 && /^no\b(?!t (sure|applicable))/i.test(given[0]!);
  if (condition.on === "value") {
    const named = condition.value !== "other" && condition.value !== "yes" && condition.value !== "no";
    const is = condition.value === "other" ? given.some(isOtherOption) : condition.value === "yes" ? yes : condition.value === "no" ? no : given.some((g) => ` ${normalizeLabel(g)} `.includes(` ${condition.value} `));
    if (!named && condition.value !== "other" && !yes && !no) return "UNKNOWN";
    return is === condition.negated ? "UNMET" : "MET";
  }
  if (!yes && !no) return "UNKNOWN";
  return (condition.on === "yes") === yes ? "MET" : "UNMET";
}

/** Why a follow-up was left alone, in words. Only a bare Yes or No is repeated. */
export function skipNote(answer: readonly string[] | null | undefined): string {
  const only = answer?.length === 1 ? /^(yes|no)$/i.exec(answer[0]!.trim())?.[1] : undefined;
  return only ? `Skipped: doesn't apply, you answered ${only[0]!.toUpperCase()}${only.slice(1).toLowerCase()} above` : "Skipped: doesn't apply to your answer above";
}

const PERSON_QUESTION_RE = /\b(your)\b/i;

/**
 * Whether a rule's answer is one to the follow-up's OWN question: never a bare Yes or No typed into a box (that is the
 * parent's), and never the candidate's name or contact details unless it asks for "your" ones.
 */
export function answersItsOwn(child: FollowUpField, value: unknown, rule: string | null): boolean {
  const textBox = !child.options && !["select", "radio", "yesno", "checkbox", "checkboxes", "combobox"].includes(child.kind);
  if (textBox && (typeof value === "boolean" || (typeof value === "string" && /^(yes|no)\.?$/i.test(value.trim())))) return false;
  if (rule && /^(firstAndLastName|firstName|lastName|fullName|email|phone)$/.test(rule)) return PERSON_QUESTION_RE.test(child.label);
  return true;
}
