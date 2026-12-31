/**
 * "Learn from my corrections": answers the user typed on the live form, reused on later applications. Pure. Values are
 * personal data: never log them, never send them to the AI. Sensitive questions are refused here both when capturing and
 * when reusing, so a row that should not exist is never used.
 */
import { isAgreementLabel } from "./field-help";
import { isFollowUpLabel } from "./follow-up";
import { z } from "zod";
import { isSignatureDateLabel, isSignatureLabel } from "./acknowledgments";
import { aiBlockReason, isSelfRatingLabel, scrubContact, type AiQuestionKind } from "./ai-answer";
import { reportLabelKey, type RecheckField } from "./fill-recheck";
import { isEeoLabel, isReferralSourceLabel, normalizeLabel, rulesRecognize } from "./form-field-mapping";
import { hasPersonalData, isOneTimeCodeLabel, isSignatureBlockLabel } from "./label-safety";

export const MAX_LEARNED_TEXT = 200;
export const MAX_LEARNED_OPTIONS_SEEN = 50;
const MAX_LEARNED_VALUES = 20;
const MAX_OPTION_CHARS = 300;

export const learnedKindSchema = z.enum(["text", "textarea", "url", "select", "radio", "yesno", "combobox", "checkboxes"]);
export type LearnedKind = z.infer<typeof learnedKindSchema>;

export const learnedValueSchema = z.object({
  values: z.array(z.string().trim().min(1).max(MAX_OPTION_CHARS)).min(1).max(MAX_LEARNED_VALUES),
});
export const learnedOptionsSchema = z.array(z.string().max(MAX_OPTION_CHARS)).max(MAX_LEARNED_OPTIONS_SEEN);

export interface LearnedAnswer {
  id: string;
  labelKey: string;
  kind: LearnedKind;
  values: string[];
  updatedAt?: Date;
}

export interface CapturedAnswer {
  label: string;
  labelKey: string;
  kind: LearnedKind;
  values: string[];
  optionsSeen?: string[];
}

export interface LearnedQuestion {
  label: string;
  kind: string;
  options?: readonly string[] | undefined;
  eeoSection?: boolean | undefined;
}

/** Facts set to true: saved work authorization and similar answers may be learned; the other blocks all still apply. */
const FACTS = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
const CONTACT_LABEL_RE = /\b(e ?mail|phone|telephone|address)\b/;
/** About somebody else, or about this one employer: the answer does not carry over. */
export const NOT_REUSABLE_RE =
  /\b(references?|referr\w*|emergency|supervisor|manager|recruiter|know (anyone|someone)|worked (here|for|at)|employed (here|by|at)|(previously|formerly) (been )?(employed|worked)|applied (here|to|at|before|previously)|interviewed)\b/;
/** A follow-up: what it asks depends on the question before it. */
export const FOLLOW_UP_RE = /^(if (yes|so|no|not|other|applicable)\b|please (specify|explain)$|other( please specify)?$|details?$)/;
/** Free text written for one job. */
export const PER_JOB_RE = /\b(why|describe|tell us|explain|cover letter|interests? you|interested in|excites? you|(got|gets|get|made|makes) you (excited|interested)|excited (about|by|for|to)|(attracts?|attracted|draws?|drew|appeals? to|motivates?) you)\b/;

/** The posting itself: its code, or what it says. */
const POSTING_RE = /\b(job|position|posting|requisition|req|vacancy|opening|role) (code|codes|number|numbers|id|ids|no|reference)\b|\b(in|on|from|of) (the|this|our) (job )?(posting|advert|advertisement|ad|listing|job description)\b|\b(position|job|role)( title)? (are you |you are |you re |being )?(applying|applied) (for|to)\b/;
/** What the applicant is sorted into, in this employer's own terms. */
const THEIR_TERMS_RE = /^(what is |whats |what s |please (select|enter|state|provide) )?(your )?(current )?(employee |applicant |student |job )?classification$/;
/** This role, this team, this employer. */
const THIS_ONE_RE = /\b(this|the) (specific |particular )?(role|job|position|posting|opening|vacancy|requisition|opportunity|internship|program|programme|team|company|employer|organi[sz]ation|location|office|site|facility|campus|department|project)\b|\b(our|us)\b/;
const PLACE = "campus|office|offices|headquarters|hq|plant|warehouse|branch|site|facility|store|hospital|clinic|terminal|airport|building|laborator(?:y|ies)|lab|center|centre|station|depot|yard";
/** Getting to a place that is named: "transportation to South Campus", "commute to our Durham office". */
const NAMED_SITE_RE = new RegExp(`\\b(?:to|at|in|from|near|on) (?:(?:the|our|its) )?(?!(?:an?|any|the|our|your|home|work|each|every|on) )(?:[\\p{L}\\p{N}]+ ){1,3}(?:${PLACE})\\b`, "u");
const GETTING_THERE = "commut\\w*|transportation|relocat\\w*|travel\\w*|report\\w*|on[- ]?site|in[- ]person|drive|shifts?";
/** The same with a city or a region, told by its capital letter: "commute to Durham". */
const NAMED_PLACE_RE = new RegExp(`\\b(?:${GETTING_THERE})\\b[^.?!]{0,40}?\\b(?:to|at|in|from|near) (?:the )?(?!(?:United States|USA?|U\\.S\\.)(?![\\w]))\\p{Lu}[\\p{L}'’-]+`, "u");

/**
 * Is the question about this job, this posting, this employer or a place it names? Such an answer is never kept for
 * another form, and one kept before this rule is never used again (`findLearned`). A question the rules answer from the
 * profile ("Will you need sponsorship for this position?") is about the candidate, however it is worded.
 */
export function isAboutOneJob(q: { label: string; kind: string; options?: readonly string[] | undefined }): boolean {
  const n = normalizeLabel(q.label);
  if (POSTING_RE.test(n) || THEIR_TERMS_RE.test(n) || NAMED_SITE_RE.test(n)) return true;
  // In Title Case Like This a capital says nothing.
  const words = q.label.split(/\s+/).filter((w) => /^\p{L}{4,}/u.test(w));
  const titled = words.length > 0 && words.filter((w) => /^\p{Lu}/u.test(w)).length / words.length > 0.6;
  if (!titled && NAMED_PLACE_RE.test(q.label)) return true;
  if (!THIS_ONE_RE.test(n) || isReferralSourceLabel(q.label)) return false;
  return !rulesRecognize({ label: q.label, kind: q.kind, required: true, ...(q.options ? { options: [...q.options] } : {}) });
}

const TEXT_LIKE: ReadonlySet<LearnedKind> = new Set(["text", "textarea", "url"]);

/** May this question's answer be stored and reused at all? */
export function isLearnableQuestion(q: LearnedQuestion): boolean {
  // "Affirmation" says something else on every form.
  if (isAgreementLabel(q.label)) return false;
  const kind = learnedKindSchema.safeParse(q.kind);
  if (!kind.success) return false; // email, tel, date, file, password, lone checkbox, unknown
  const n = normalizeLabel(q.label);
  if (n === "") return false;
  // A code, or a label quoting the user's email or phone, never comes round again.
  if (isOneTimeCodeLabel(q.label) || hasPersonalData(q.label) || isSignatureBlockLabel(q.label)) return false;
  if (q.eeoSection || isEeoLabel(q.label) || isSignatureLabel(q.label) || isSignatureDateLabel(q.label)) return false;
  if (CONTACT_LABEL_RE.test(n) || NOT_REUSABLE_RE.test(n) || FOLLOW_UP_RE.test(n) || isFollowUpLabel(q.label)) return false;
  if (TEXT_LIKE.has(kind.data) && PER_JOB_RE.test(n)) return false;
  if (isAboutOneJob(q)) return false;
  const aiKind: AiQuestionKind = kind.data === "url" ? "text" : kind.data;
  const reason = aiBlockReason({ label: q.label, kind: aiKind, ...(q.options ? { options: [...q.options] } : {}) }, FACTS);
  // Relocation willingness is kept from the model, but the user's own answer carries over.
  // So do legal and government history: only the user's own word ever answers them.
  // How they rate themselves is theirs too, word for word the same question.
  return reason === null || reason === "COMMITMENT" || reason === "HISTORY" || (reason === "NOT_ESTABLISHED" && isSelfRatingLabel(q.label));
}

/** The values worth keeping, or null: nothing, an essay, or contact details. */
export function learnableValues(values: readonly string[], kind: LearnedKind): string[] | null {
  const clean = values.map((v) => v.trim()).filter((v) => v !== "");
  const parsed = learnedValueSchema.safeParse({ values: clean });
  if (!parsed.success) return null;
  if (TEXT_LIKE.has(kind) && (clean.length !== 1 || (clean[0]?.length ?? 0) > MAX_LEARNED_TEXT)) return null;
  if (clean.some((v) => scrubContact(v, MAX_OPTION_CHARS) !== v)) return null;
  return parsed.data.values;
}

/**
 * Folds one read-only look at the form into what will be saved. Only questions in `openLabels` (the ones the run left to
 * the user) count. The latest read wins; a field the user emptied is dropped; a field gone from the page is kept.
 */
export function collectLearned(into: Map<string, CapturedAnswer>, openLabels: ReadonlySet<string>, fields: readonly RecheckField[]): void {
  const byLabel = new Map<string, RecheckField[]>();
  for (const f of fields) byLabel.set(reportLabelKey(f.label), [...(byLabel.get(reportLabelKey(f.label)) ?? []), f]);
  for (const [label, matches] of byLabel) {
    if (!openLabels.has(label)) continue;
    const f = matches[0];
    // Several fields sharing a label cannot be told apart.
    if (!f || matches.length > 1) continue;
    const kind = learnedKindSchema.safeParse(f.kind);
    if (!kind.success || f.eeo || !isLearnableQuestion(f)) continue;
    const labelKey = normalizeLabel(f.label);
    const key = `${labelKey}|${kind.data}`;
    const raw = f.value === undefined ? [] : typeof f.value === "string" ? [f.value] : f.value;
    const values = f.filled ? learnableValues(raw, kind.data) : null;
    if (!values) {
      into.delete(key);
      continue;
    }
    const optionsSeen = f.options?.slice(0, MAX_LEARNED_OPTIONS_SEEN).map((o) => o.slice(0, MAX_OPTION_CHARS));
    into.set(key, { label, labelKey, kind: kind.data, values, ...(optionsSeen && optionsSeen.length > 0 ? { optionsSeen } : {}) });
  }
}

// ---------- reuse ----------

/** Case and punctuation do not count; symbols that change the meaning ("C#", "C++", "<1") do. */
const optionKey = (text: string): string =>
  text.toLowerCase().replace(/(?!#)\p{P}/gu, " ").replace(/\s+/g, " ").trim();

/** The one option equal to `value`, else null. */
export function exactOptionIndex(options: readonly string[], value: string): number | null {
  const wanted = optionKey(value);
  if (wanted === "") return null;
  const hits = options.flatMap((o, i) => (optionKey(o) === wanted ? [i] : []));
  return hits.length === 1 ? (hits[0] ?? null) : null;
}

const SINGLE: ReadonlySet<string> = new Set(["select", "radio", "yesno", "combobox"]);
const MULTI: ReadonlySet<string> = new Set(["checkboxes", "combobox"]);

export function compatible(a: string, b: string): boolean {
  return a === b || (TEXT_LIKE.has(a as LearnedKind) && TEXT_LIKE.has(b as LearnedKind)) || (SINGLE.has(a) && SINGLE.has(b)) || (MULTI.has(a) && MULTI.has(b));
}

export interface LearnedHit {
  id: string;
  /** An array for checkbox groups and multi-selects. Option texts are the CURRENT form's. */
  value: string | string[];
}

const LEAD_RE = /^(?:please )?(?:(?:select|choose|indicate|specify|enter|provide|state) )?(?:(?:what is|whats|which is) )?(?:your |the )?/;
const TAIL_RE = /(?: (?:required|optional|(?:please )?(?:select|choose)(?: (?:one|an option|one option|an answer))?|yes no|yes or no))+$/;

/**
 * A normalized label without the words around a question that never change what it asks: "Please select your preferred
 * team (select one)" and "Preferred team". Everything else, order included, must be the same.
 */
export function askKey(labelKey: string): string {
  const bare = labelKey.replace(TAIL_RE, "").replace(LEAD_RE, "").trim();
  return bare.split(" ").length >= 2 ? bare : labelKey;
}

/** The past answer for this question, or null. Choice values must all be options the form offers now. */
export function findLearned(
  q: LearnedQuestion & { multi?: boolean | undefined; maxLength?: number | undefined },
  answers: readonly LearnedAnswer[],
): LearnedHit | null {
  if (answers.length === 0 || !isLearnableQuestion(q)) return null;
  const key = normalizeLabel(q.label);
  const candidates = answers
    .filter((a) => (a.labelKey === key || askKey(a.labelKey) === askKey(key)) && compatible(a.kind, q.kind))
    .sort((a, b) => Number(b.labelKey === key) - Number(a.labelKey === key) || Number(b.kind === q.kind) - Number(a.kind === q.kind) || (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0));
  return resolveStored(q, candidates, TEXT_LIKE.has(q.kind as LearnedKind) ? Math.min(MAX_LEARNED_TEXT, q.maxLength ?? MAX_LEARNED_TEXT) : null);
}

/**
 * The first candidate this question can take, in the order given. `textLimit` is set for typed answers; choices (null)
 * must all be options the form offers now.
 */
export function resolveStored(
  q: LearnedQuestion & { multi?: boolean | undefined },
  candidates: readonly { id: string; values: string[] }[],
  textLimit: number | null,
): LearnedHit | null {
  const many = q.kind === "checkboxes" || q.multi === true;
  const options = q.options ?? [];

  for (const a of candidates) {
    if (!many && a.values.length !== 1) continue;
    let values: string[];
    if (textLimit !== null) {
      values = a.values;
      if ((values[0]?.length ?? 0) > textLimit) continue;
    } else if (options.length > 0) {
      values = a.values.flatMap((v) => {
        const i = exactOptionIndex(options, v);
        return i === null ? [] : [options[i] ?? ""];
      });
      if (values.length !== a.values.length) continue;
    } else if (q.kind === "combobox") {
      values = a.values; // Its options are only known once opened: the caller picks an exact one or nothing.
    } else {
      continue;
    }
    if (values.length === 0) continue;
    return { id: a.id, value: many ? values : (values[0] ?? "") };
  }
  return null;
}
