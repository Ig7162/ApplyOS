/**
 * The floor under "filled" and "Ready": a form is an application only if the candidate is on it, by name or resume. An
 * email or phone alone is a sign-in step, a job alert or a newsletter, so it needs two more answers beside it. A chat
 * box or a search bar never qualifies. Pure.
 */
import { normalizeLabel } from "./form-field-mapping";

export interface HeldField {
  label: string;
  kind: string;
  filled: boolean;
}

const IDENTITY_RE =
  /^((your |candidate |applicant |legal |preferred |personal |primary |contact )*((first|last|full|given|family|middle|legal|preferred) )*name|surname|(your |personal |primary |contact |candidate |applicant )*e ?mail( address)?|(your |personal |primary |contact |mobile |cell |home )*(phone|telephone|mobile)( number| no)?)( required)?$/;
const RESUME_RE = /\b(resume|r\u00e9sum\u00e9|cv|curriculum vitae)\b/;

/** A held answer that names the candidate, or their resume on the form. */
export function isCandidateField(f: HeldField): boolean {
  if (!f.filled) return false;
  const n = normalizeLabel(f.label);
  if (f.kind === "file") return RESUME_RE.test(n);
  if (f.kind === "email" || f.kind === "tel") return true;
  return IDENTITY_RE.test(n) || /\b(first|last|family|given|full) name$/.test(n);
}

const CONTACT_RE = /\b(e ?mail|phone|telephone|mobile)\b/;
/** Boxes that sign-in steps, job alerts and newsletters also have. */
const NOT_AN_ANSWER_RE = /\b(passwords?|passcode|user ?name|search|keywords?|alerts?|how often|frequency|subscribe|newsletters?|remember me|stay signed in|verification|code|country|language|location|category)\b/;

const isContact = (f: HeldField): boolean => f.kind === "email" || f.kind === "tel" || CONTACT_RE.test(normalizeLabel(f.label));

/** What the pages of one run have shown so far. Holds labels only, never a value. */
export interface ApplicationSigns {
  /** By name or resume. */
  named: boolean;
  /** By email or phone. */
  contact: boolean;
  /** Other questions that hold an answer. */
  answers: ReadonlySet<string>;
}
export const NO_SIGNS: ApplicationSigns = { named: false, contact: false, answers: new Set() };

export function addSigns(before: ApplicationSigns, fields: readonly HeldField[]): ApplicationSigns {
  const mine = fields.filter(isCandidateField);
  const others = fields.filter((f) => f.filled && f.kind !== "password" && f.kind !== "checkbox" && !isCandidateField(f) && !isContact(f) && !NOT_AN_ANSWER_RE.test(normalizeLabel(f.label)));
  return {
    named: before.named || mine.some((f) => !isContact(f)),
    contact: before.contact || mine.some(isContact),
    answers: new Set([...before.answers, ...others.map((f) => normalizeLabel(f.label))]),
  };
}

export const isApplication = (s: ApplicationSigns): boolean => s.named || (s.contact && s.answers.size >= 2);

export const holdsCandidate = (fields: readonly HeldField[]): boolean => isApplication(addSigns(NO_SIGNS, fields));

/** Is this all the form asked for: an email or a phone number? Judged from labels, for checks stored before the rule above. */
export const onlyContactLabels = (labels: readonly string[]): boolean => labels.length > 0 && labels.every((l) => CONTACT_RE.test(normalizeLabel(l)));
