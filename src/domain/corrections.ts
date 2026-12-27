/**
 * "This is wrong": the user's correction of one question's answer, and what it does on later forms. Pure. A correction
 * comes before rules, the intent classifier, the equivalence picker, past answers, replay and the model, for that
 * wording and that user only. It never holds what a learned answer may not hold: those keep only "ask me". Values are
 * personal data: never log them, never send them to the AI.
 */
import { z } from "zod";
import { aiBlockReason } from "./ai-answer";
import { isCoverLetterField } from "./cover-letter";
import { reportLabelKey } from "./fill-recheck";
import { DEMOGRAPHIC_RE, SECRET_RE } from "./fill-report";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";
import { homeAddressPart } from "./home-address";
import { scrubLabel } from "./label-safety";
import { compatible, isLearnableQuestion, learnableValues, learnedKindSchema, resolveStored, type LearnedHit, type LearnedQuestion } from "./learned-answers";
import { findPrepared, type PreparedAnswer } from "./prepared";
import { isPrivateScreeningLabel } from "./saved-screening";

export const correctionEffectSchema = z.enum(["ANSWER", "ASK", "BLANK"]);
export type CorrectionEffect = z.infer<typeof correctionEffectSchema>;
export const correctionReasonSchema = z.enum(["OUT_OF_DATE", "MISREAD", "WRONG_CHOICE", "UNTRUE"]);
export type CorrectionReason = z.infer<typeof correctionReasonSchema>;

export const REASON_WORDS: Readonly<Record<CorrectionReason, string>> = {
  OUT_OF_DATE: "My saved answer is out of date",
  MISREAD: "It misread the question",
  WRONG_CHOICE: "Right answer, wrong choice from the list",
  UNTRUE: "AI wrote something untrue",
};

export const CORRECTION_ID_PREFIX = "correction:";
export const ASK_NOTE = "You asked to answer this one yourself";
export const BLANK_NOTE = "Left blank: your correction";

export interface Correction {
  id: string;
  labelKey: string;
  kind: string;
  effect: CorrectionEffect;
  /** ANSWER only. */
  values: string[];
  /** Set for a wrong pick from a list: the correction belongs to that list. */
  optionsHash: string | null;
}

/** The label as stored and matched: cut as a report cuts it, with links, emails and phones taken out. */
export const correctionLabel = (label: string): string => scrubLabel(reportLabelKey(label));
export const correctionKey = (label: string): string => normalizeLabel(correctionLabel(label));

/** A short fingerprint of a list's option texts (FNV-1a). Order and punctuation do not count. */
export function optionsHash(options: readonly string[]): string {
  let h = 0x811c9dc5;
  for (const c of options.map((o) => normalizeLabel(o)).sort().join("\n")) {
    h ^= c.codePointAt(0) ?? 0;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export type CorrectionQuestion = LearnedQuestion & { multi?: boolean | undefined; maxLength?: number | undefined };

/** May a correction hold this question's answer? Never more than a learned answer may. */
export function mayHoldAnswer(q: CorrectionQuestion & { source?: string | undefined }): boolean {
  const n = normalizeLabel(q.label);
  if (q.source === "eeo" || q.eeoSection || isEeoLabel(q.label) || DEMOGRAPHIC_RE.test(n) || SECRET_RE.test(n)) return false;
  if (isPrivateScreeningLabel(q.label) || homeAddressPart(q.label) !== null) return false;
  // A job or school panel's box is about that entry of the history, which changes.
  if (/\((work experience|education|experience) \d+\)/i.test(q.label)) return false;
  if (aiBlockReason({ label: q.label, kind: "text" }, { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true }) === "ATTESTATION") return false;
  return isLearnableQuestion(q);
}

/** The values a correction may store, or null: only "ask me" is kept. */
export function correctionValues(q: CorrectionQuestion & { source?: string | undefined }, values: readonly string[]): string[] | null {
  const kind = learnedKindSchema.safeParse(q.kind);
  return kind.success && mayHoldAnswer(q) ? learnableValues(values, kind.data) : null;
}

/** Cover letters have their own approval, and a file is not an answer. */
export const isCorrectable = (e: { label: string; kind: string }): boolean => e.kind !== "file" && e.kind !== "password" && !isCoverLetterField(e) && correctionKey(e.label) !== "";

export function findCorrection(q: { label: string; kind: string; options?: readonly string[] | undefined }, list: readonly Correction[]): Correction | null {
  if (list.length === 0) return null;
  const key = correctionKey(q.label);
  const hits = list.filter((c) => c.labelKey === key && (c.kind === q.kind || compatible(c.kind, q.kind)));
  const hit = hits.find((c) => c.kind === q.kind) ?? hits[0];
  if (!hit) return null;
  if (hit.optionsHash !== null && q.options && q.options.length > 0 && optionsHash(q.options) !== hit.optionsHash) return null;
  return hit;
}

export type CorrectionVerdict = { do: "ask" } | { do: "blank" } | { do: "answer"; hit: LearnedHit };

const TYPED: ReadonlySet<string> = new Set(["text", "textarea", "url"]);

/**
 * What the run must do with this question, or null: no correction speaks about it. A corrected answer the form cannot
 * take (not one of its options, too long) goes to the user, never back to the route that was wrong.
 */
export function applyCorrection(q: CorrectionQuestion, list: readonly Correction[]): CorrectionVerdict | null {
  const c = findCorrection(q, list);
  if (!c) return null;
  if (c.effect === "BLANK") return { do: "blank" };
  if (c.effect === "ASK" || !mayHoldAnswer(q)) return { do: "ask" };
  const hit = resolveStored(q, [{ id: `${CORRECTION_ID_PREFIX}${c.id}`, values: c.values }], TYPED.has(q.kind) ? (q.maxLength ?? 2000) : null);
  return hit ? { do: "answer", hit } : { do: "ask" };
}

/**
 * The run's question: what does a correction say, and does an answer the user typed for THIS application stand? Only
 * "ask me" gives way to it (that answer is them being asked); a corrected value or "leave blank" outranks every replay.
 */
export function correctionForRun(
  q: CorrectionQuestion,
  list: readonly Correction[],
  kept: readonly PreparedAnswer[],
): { verdict: CorrectionVerdict; replayed: boolean } | null {
  const verdict = applyCorrection(q, list);
  if (!verdict) return null;
  if (verdict.do === "ask") {
    const own = findPrepared(q, kept);
    if (own?.origin === "you") return { verdict: { do: "answer", hit: own }, replayed: true };
  }
  return { verdict, replayed: false };
}
