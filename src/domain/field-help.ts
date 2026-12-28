/**
 * The help text under a question (description, hint, aria-describedby). It is part of what answering accepts, so every
 * agreement and private check reads it too. It never grants anything the label alone would not. Pure.
 */
import { finalQuestion, leadingQuestion, isScreenOut } from "./preamble";

export const HELP_MAX = 2000;

const folded = (text: string): string => text.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** A title that only asks for agreement: "Affirmation", "Authorization and Acknowledgement". Never a model's. */
const AGREEMENT_LABEL_RE =
  /^(required )?(affirmation|attestation|certification|acknowledge?ment|authori[sz]ation)( and [a-z ]+)?( required)?$|\b(affirmation|attestation|acknowledge?ment)( required)?$/;
export const isAgreementLabel = (label: string): boolean => AGREEMENT_LABEL_RE.test(folded(label));

/** Terms no permission covers when they are bundled into a description. */
const HARD_TERMS_RE =
  /\b(at will|arbitrat\w*|waiv\w*|non ?compet\w*|non ?solicit\w*|non ?disclosure|indemnif\w*|background (check|screen\w*|investigation)|drug (test|screen)\w*|consumer report|credit (check|report))\b/;
export const hasHardTerms = (help: string): boolean => HARD_TERMS_RE.test(folded(help));

/** Writing in this box signs or accepts something. */
const BINDING_RE =
  /\bby (signing|typing|entering|writing|providing|submitting|checking|ticking|clicking|selecting)\b|\b(i|you) (hereby )?(certify|affirm|attest|acknowledge|agree|understand|consent|declare)\b|\bhereby\b/;
export const isBinding = (help: string): boolean => hasHardTerms(help) || BINDING_RE.test(folded(help));

const QUESTION_START_RE = /^(will|would|do|does|did|are|is|am|have|has|can|could|what|which|how|where|when)\b/i;

/** A label that is a heading ("Employment Eligibility Information"), not a question of its own. */
export function isTitleLabel(label: string): boolean {
  return !label.includes("?") && folded(label).split(" ").length <= 7;
}

/** The one question a description asks, under the preamble guards. Null = none, several, or words that could alter it. */
export function helpQuestion(help: string): string | null {
  const text = help.replace(/\s+/g, " ").trim();
  if (text.split("?").length !== 2 || isScreenOut(text) || isBinding(text)) return null;
  if (!text.endsWith("?")) return leadingQuestion(text);
  const last = finalQuestion(text);
  if (last) return last;
  // A lone sentence: nothing stands before it.
  return /[.!:;]\s/.test(text) || !QUESTION_START_RE.test(text) ? null : text;
}
