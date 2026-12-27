/**
 * The floor under "filled" and "Ready": a form is an application only if the candidate is on it, by name, email, phone
 * or resume. A chat box, a job alert or a search bar never qualifies. Pure.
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

export const holdsCandidate = (fields: readonly HeldField[]): boolean => fields.some(isCandidateField);
