/**
 * "Prepared applications": a filled form is parked while the user is away and refilled the same way later. Pure.
 * Answers are personal data: never log them. EEO answers, passwords, files, consents and signatures are never kept
 * (consented EEO is read from the profile again, and agreements stay the user's or their opt-in's).
 */
import { z } from "zod";
import { isSignatureDateLabel, isSignatureLabel } from "./acknowledgments";
import { ackCategories } from "./acknowledgments";
import { isScreenOut } from "./preamble";
import { coversAbroad } from "./saved-choice";
import { aiBlockReason, type AiQuestionKind } from "./ai-answer";
import { reportLabelKey, type RecheckField } from "./fill-recheck";
import { DEMOGRAPHIC_RE, SECRET_RE, type FillReportEntry, type FillSource } from "./fill-report";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";
import { compatible, resolveStored, type LearnedHit, type LearnedQuestion } from "./learned-answers";
import { isAboutAnotherParty } from "./other-party";
import { isSetupFactQuestion } from "./setup-questions";

export const DEFAULT_PARK_AFTER_MINUTES = 10;
export const MIN_PARK_AFTER_MINUTES = 2;
export const MAX_PARK_AFTER_MINUTES = 60;
export const parkAfterSchema = z.coerce.number().int().min(MIN_PARK_AFTER_MINUTES).max(MAX_PARK_AFTER_MINUTES);
export const PREPARED_RETENTION_DAYS = 30;

const MAX_VALUE = 5000;
const MAX_VALUES = 20;
const MAX_ANSWERS = 300;

const kindSchema = z.enum(["text", "textarea", "url", "email", "tel", "date", "select", "radio", "yesno", "combobox", "checkboxes"]);
type PreparedKind = z.infer<typeof kindSchema>;
const TYPED: ReadonlySet<string> = new Set<PreparedKind>(["text", "textarea", "url", "email", "tel", "date"]);

/** Who wrote the value the first time, so a replay is shown (and gated) as what it was. */
const originSchema = z.enum(["rules", "ai", "draft", "you"]);
export type PreparedOrigin = z.infer<typeof originSchema>;

export const preparedAnswerSchema = z.object({
  labelKey: z.string().min(1).max(2000),
  kind: kindSchema,
  values: z.array(z.string().min(1).max(MAX_VALUE)).min(1).max(MAX_VALUES),
  origin: originSchema,
});
export type PreparedAnswer = z.infer<typeof preparedAnswerSchema>;
export const preparedAnswersSchema = z.array(preparedAnswerSchema).max(MAX_ANSWERS);

/** Saved work authorization and similar answers are facts, not attestations. */
const FACTS = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };

function mayKeep(label: string, kind: string, options?: readonly string[]): kind is PreparedKind {
  if (!kindSchema.safeParse(kind).success) return false; // file, password, lone checkbox, unknown
  const n = normalizeLabel(label);
  if (n === "" || isEeoLabel(label) || DEMOGRAPHIC_RE.test(n) || SECRET_RE.test(n)) return false;
  if (isSignatureLabel(label) || isSignatureDateLabel(label)) return false;
  // Agreements and attestations, by the question or by any of its options.
  const attests = (text: string) => aiBlockReason({ label: text, kind: "select" }, FACTS) === "ATTESTATION";
  return !attests(label) && !(options ?? []).some(attests);
}

const originOf = (e: FillReportEntry): PreparedOrigin =>
  e.outcome === "AI_DRAFT" ? "draft" : e.outcome === "AI_FILLED" ? "ai" : e.source === "you" ? "you" : "rules";

/** Another person's detail is only ever the user's to give: an older rules or AI value may be the candidate's own. */
const notOurs = (label: string, origin: PreparedOrigin): boolean => origin !== "you" && isAboutAnotherParty(label);

/**
 * Collects what the form holds. `observe` takes each read-only look at the page (the latest wins, an emptied field is
 * dropped); `answers` adds what only the report knows (earlier pages of a multi-step form).
 */
export function createPreparedCapture(previous: readonly PreparedAnswer[] = []) {
  const kept = new Map<string, PreparedAnswer>(previous.map((a) => [`${a.labelKey}|${a.kind}`, a]));
  const emptied = new Set<string>();

  return {
    observe(fields: readonly RecheckField[]): void {
      const byLabel = new Map<string, RecheckField[]>();
      for (const f of fields) byLabel.set(reportLabelKey(f.label), [...(byLabel.get(reportLabelKey(f.label)) ?? []), f]);
      for (const [label, matches] of byLabel) {
        const f = matches[0];
        if (!f || f.eeo || !mayKeep(label, f.kind, f.options)) continue;
        const labelKey = normalizeLabel(label);
        const key = `${labelKey}|${f.kind}`;
        const raw = f.value === undefined ? [] : typeof f.value === "string" ? [f.value] : [...f.value];
        // Several fields sharing a label cannot be told apart.
        const parsed = preparedAnswerSchema.safeParse({ labelKey, kind: f.kind, values: raw.filter((v) => v.trim() !== ""), origin: "you" });
        if (matches.length === 1 && f.filled && parsed.success) {
          emptied.delete(key);
          kept.set(key, parsed.data);
        } else {
          kept.delete(key);
          if (!f.filled) emptied.add(key);
        }
      }
    },

    answers(entries: readonly FillReportEntry[]): PreparedAnswer[] {
      const out = new Map(kept);
      // The page read marks every value "you", so the report's word on who wrote it decides.
      const madeForUs = new Set<string>();
      for (const e of entries) {
        if (e.source === "eeo" || e.source === "none" || !mayKeep(e.label, e.kind)) continue;
        if (e.outcome !== "FILLED" && e.outcome !== "AI_FILLED" && e.outcome !== "AI_DRAFT") continue;
        // Worded as an agreement: the rules answer it again from the saved answer, never a replayed copy.
        if (e.source === "saved_answer" && ackCategories({ label: e.label }).length > 0) continue;
        const labelKey = normalizeLabel(e.label);
        if (notOurs(e.label, originOf(e))) {
          madeForUs.add(labelKey);
          continue;
        }
        const key = `${labelKey}|${e.kind}`;
        const seen = out.get(key);
        // The page's value is exact; the report's says who wrote it.
        if (seen) {
          const previousOrigin = seen.origin;
          out.set(key, { ...seen, origin: e.source === "past_answer" && previousOrigin !== "you" ? previousOrigin : originOf(e) });
          continue;
        }
        // Report values are masked or cut for display: those are never typed back into a form.
        const value = e.value;
        if (emptied.has(key) || !value || value.includes("***") || value.endsWith("…") || (e.kind === "checkboxes" && value.includes(";"))) continue;
        const parsed = preparedAnswerSchema.safeParse({ labelKey, kind: e.kind, values: [value], origin: originOf(e) });
        if (parsed.success) out.set(key, parsed.data);
      }
      // A signature box's name and date are written again by the rules, or not at all.
      const signed = new Set(entries.filter((e) => e.signed).map((e) => normalizeLabel(e.label)));
      return [...out.values()].filter((a) => !signed.has(a.labelKey) && !madeForUs.has(a.labelKey) && !notOurs(a.labelKey, a.origin)).slice(0, MAX_ANSWERS);
    },
  };
}

export const PREPARED_ID_PREFIX = "prepared:";

export interface PreparedHit extends LearnedHit {
  origin: PreparedOrigin;
}

/** A wording the model may not answer today: an answer it gave under older rules is not typed back. */
function neverForModel(q: LearnedQuestion): boolean {
  const options = q.options ? { options: [...q.options] } : {};
  return isSetupFactQuestion(q.label) || aiBlockReason({ label: q.label, kind: q.kind as AiQuestionKind, ...options }, FACTS) !== null;
}

/** The saved answer for this question, or null. Choices must still be options the form offers now. */
export function findPrepared(
  q: LearnedQuestion & { multi?: boolean | undefined; maxLength?: number | undefined },
  answers: readonly PreparedAnswer[],
): PreparedHit | null {
  if (answers.length === 0 || q.eeoSection || !mayKeep(q.label, q.kind, q.options)) return null;
  const key = normalizeLabel(q.label);
  const blocked = neverForModel(q);
  // Where an answer screens the application out, only the user's own answer is typed back; the rules answer again.
  const screened = isScreenOut(q.label);
  // A move abroad that an older rule or the AI chose from the plain "willing to relocate" is not typed back.
  const abroad = (a: PreparedAnswer): boolean => a.origin !== "you" && /relocat/i.test(q.label) && a.values.some(coversAbroad);
  const candidates = answers
    .filter((a) => !(blocked && (a.origin === "ai" || a.origin === "draft")) && !(screened && a.origin !== "you") && !abroad(a))
    // The candidate's own email and phone come from the profile as it is now, not from a copy a rule made earlier.
    .filter((a) => a.labelKey === key && compatible(a.kind, q.kind) && !notOurs(q.label, a.origin) && !(a.origin === "rules" && (q.kind === "email" || q.kind === "tel")))
    .sort((a, b) => Number(b.kind === q.kind) - Number(a.kind === q.kind))
    .map((a) => ({ id: `${PREPARED_ID_PREFIX}${a.labelKey}|${a.kind}`, values: a.values, origin: a.origin }));
  const limit = TYPED.has(q.kind) ? Math.min(MAX_VALUE, q.maxLength ?? MAX_VALUE) : null;
  for (const c of candidates) {
    const hit = resolveStored(q, [c], limit);
    if (hit) return { ...hit, origin: c.origin };
  }
  return null;
}

/** A replayed answer is reported as whoever wrote it first, not as a "past answer". */
export function relabelReplayed(entry: FillReportEntry, origin: PreparedOrigin): FillReportEntry {
  if (origin === "ai" || origin === "draft") return { ...entry, outcome: origin === "ai" ? "AI_FILLED" : "AI_DRAFT", source: "ai" };
  const source: FillSource = origin === "you" ? "you" : "saved_answer";
  return { ...entry, source };
}

/** Required fields still waiting for the user (labels only). */
export function neededLabels(entries: readonly FillReportEntry[]): string[] {
  const labels = entries.filter((e) => e.required && (e.outcome === "NEEDS_YOU" || e.outcome === "FAILED")).map((e) => e.label);
  return [...new Set(labels)].slice(0, 20);
}

/** May a later replay of this form be submitted without the user looking at it? */
export function replayMayAutoSubmit(input: { humanTouched: boolean; answers: readonly PreparedAnswer[]; notes: readonly string[] }): boolean {
  return !input.humanTouched && input.answers.every((a) => a.origin === "rules") && !input.notes.some((n) => /double-check|AI/.test(n));
}

export function preparedTitle(count: number): string {
  return count === 1 ? "1 application is waiting for you" : `${count} applications are waiting for you`;
}
