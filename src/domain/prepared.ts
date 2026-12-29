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
import { answerFromSchema, DEMOGRAPHIC_RE, sanitizeReportValue, SECRET_RE, type FillReportEntry, type FillSource } from "./fill-report";
import { isEeoLabel, normalizeLabel, normalizeOptionText } from "./form-field-mapping";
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

/** For a value ApplyOS wrote: the source line it had then, so a replay can show it again. */
const wasSchema = z.object({ source: z.enum(["profile", "saved_answer", "past_answer"]), from: answerFromSchema.optional() });
export type PreparedWas = z.infer<typeof wasSchema>;

/** For a draft the AI wrote: what its review notes said, so a refilled form shows them again. */
const wroteSchema = answerFromSchema.pick({ basis: true, vague: true });
export type PreparedWrote = z.infer<typeof wroteSchema>;

export const preparedAnswerSchema = z.object({
  labelKey: z.string().min(1).max(2000),
  kind: kindSchema,
  values: z.array(z.string().min(1).max(MAX_VALUE)).min(1).max(MAX_VALUES),
  origin: originSchema,
  /** "you" rows only: the user was seen to type it. Rows from before this mark were stamped "you" by a mere page read. */
  typed: z.literal(true).optional(),
  was: wasSchema.optional(),
  wrote: wroteSchema.optional(),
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

const fold = (v: string): string => normalizeOptionText(v) || v.trim();
const sameValues = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.map(fold).sort().join("\n") === b.map(fold).sort().join("\n");

/** Is this what the report says ApplyOS wrote? The report's value is masked or cut, so the page's is shaped the same way. */
function isWhatWeWrote(e: FillReportEntry, values: readonly string[]): boolean {
  if (e.source === "you" || e.value === undefined) return false;
  const value = e.kind === "checkboxes" ? [...values] : values[0];
  const shown = sanitizeReportValue({ label: e.label, kind: e.kind, outcome: e.outcome, source: e.source, value });
  return shown !== undefined && fold(shown) === fold(e.value);
}

type Writer = Pick<PreparedAnswer, "origin" | "typed" | "was" | "wrote">;

const wroteOf = (e: FillReportEntry): PreparedWrote | undefined =>
  e.from?.basis || e.from?.vague ? { ...(e.from.basis ? { basis: e.from.basis } : {}), ...(e.from.vague ? { vague: e.from.vague } : {}) } : undefined;

/** Who the report says wrote this entry, given what was known about the answer before. */
function writerOf(e: FillReportEntry, seen: PreparedAnswer | undefined): Writer {
  // Replayed: as typed, or not, as the copy it came from.
  if (e.from?.earlier) return { origin: "you", ...(seen?.typed ? { typed: true as const } : {}) };
  // An old "you" row with nothing to show it was typed stays as it was.
  if (e.source === "you" && e.from?.again) return { origin: "you" };
  const origin = originOf(e);
  if (origin === "you") return { origin, typed: true };
  if (origin !== "rules") {
    const wrote = wroteOf(e);
    return { origin, ...(wrote ? { wrote } : {}) };
  }
  // A past answer replayed under its old name: whoever wrote it first still did.
  if (e.source === "past_answer" && seen && seen.origin !== "you") return { origin: seen.origin, ...(seen.was ? { was: seen.was } : {}) };
  if (e.from?.again || (e.source !== "profile" && e.source !== "saved_answer" && e.source !== "past_answer")) {
    return { origin, ...(seen?.was ? { was: seen.was } : {}) };
  }
  return { origin, was: { source: e.source, ...(e.from ? { from: e.from } : {}) } };
}

const written = (a: PreparedAnswer, w: Writer): PreparedAnswer => ({ labelKey: a.labelKey, kind: a.kind, values: a.values, ...w });

/**
 * Collects what the form holds. `observe` takes each read-only look at the page (the latest wins, an emptied field is
 * dropped); `answers` adds what only the report knows (earlier pages of a multi-step form). A value is "you" only
 * when the user typed it: an answer they gave, or a change seen after they had the keyboard. A page read alone never
 * says who wrote a value.
 */
export function createPreparedCapture(previous: readonly PreparedAnswer[] = []) {
  const kept = new Map<string, PreparedAnswer>(previous.map((a) => [`${a.labelKey}|${a.kind}`, a]));
  /** Each field as it last was before the user could type. */
  const ours = new Map<string, PreparedAnswer>();
  /** "Changed by the user" with no earlier look to compare with: the report may still show it was ApplyOS's. */
  const unsure = new Set<string>();
  const changed = new Set<string>();
  const emptied = new Set<string>();

  return {
    observe(fields: readonly RecheckField[], userHadControl = false): void {
      const byLabel = new Map<string, RecheckField[]>();
      for (const f of fields) byLabel.set(reportLabelKey(f.label), [...(byLabel.get(reportLabelKey(f.label)) ?? []), f]);
      for (const [label, matches] of byLabel) {
        const f = matches[0];
        if (!f || f.eeo || !mayKeep(label, f.kind, f.options)) continue;
        const labelKey = normalizeLabel(label);
        const key = `${labelKey}|${f.kind}`;
        const raw = f.value === undefined ? [] : typeof f.value === "string" ? [f.value] : [...f.value];
        // Several fields sharing a label cannot be told apart.
        const parsed = preparedAnswerSchema.safeParse({ labelKey, kind: f.kind, values: raw.filter((v) => v.trim() !== ""), origin: "rules" });
        if (matches.length !== 1 || !f.filled || !parsed.success) {
          kept.delete(key);
          if (!f.filled) emptied.add(key);
          continue;
        }
        emptied.delete(key);
        const { values } = parsed.data;
        const prev = kept.get(key);
        const before = ours.get(key);
        let next: PreparedAnswer;
        if (prev && sameValues(prev.values, values)) next = { ...prev, values };
        else if (!userHadControl) next = { ...(prev ?? parsed.data), values };
        else if (before && sameValues(before.values, values)) {
          next = { ...before, values };
          changed.delete(key);
          unsure.delete(key);
        } else {
          next = { ...parsed.data, origin: "you", typed: true };
          changed.add(key);
          if (before) unsure.delete(key);
          else unsure.add(key);
        }
        kept.set(key, next);
        if (!userHadControl) ours.set(key, next);
      }
    },

    answers(entries: readonly FillReportEntry[]): PreparedAnswer[] {
      const out = new Map(kept);
      const madeForUs = new Set<string>();
      for (const e of entries) {
        if (e.source === "eeo" || e.source === "none" || !mayKeep(e.label, e.kind)) continue;
        if (e.outcome !== "FILLED" && e.outcome !== "AI_FILLED" && e.outcome !== "AI_DRAFT") continue;
        // Worded as an agreement: the rules answer it again from the saved answer, never a replayed copy.
        if (e.source === "saved_answer" && ackCategories({ label: e.label }).length > 0) continue;
        const labelKey = normalizeLabel(e.label);
        const key = `${labelKey}|${e.kind}`;
        const seen = out.get(key);
        // What the user changed on the page stays theirs, unless it turns out to be what ApplyOS wrote.
        const theirs = seen !== undefined && changed.has(key) && !(unsure.has(key) && isWhatWeWrote(e, seen.values));
        const writer: Writer = theirs ? { origin: "you", typed: true } : writerOf(e, seen);
        if (notOurs(e.label, writer.origin)) {
          madeForUs.add(labelKey);
          continue;
        }
        // The page's value is exact; the report's says who wrote it, also under another kind's name for the field.
        for (const [other, a] of out) {
          if (other !== key && a.labelKey === labelKey && !changed.has(other) && seen && sameValues(a.values, seen.values)) out.set(other, written(a, writer));
        }
        if (seen) {
          out.set(key, written(seen, writer));
          continue;
        }
        // Report values are masked or cut for display: those are never typed back into a form.
        const value = e.value;
        if (emptied.has(key) || !value || value.includes("***") || value.endsWith("…") || (e.kind === "checkboxes" && value.includes(";"))) continue;
        const parsed = preparedAnswerSchema.safeParse({ labelKey, kind: e.kind, values: [value], ...writer });
        if (parsed.success) out.set(key, parsed.data);
      }
      // A signature box's name and date are written again by the rules, or not at all.
      const signed = new Set(entries.filter((e) => e.signed).map((e) => normalizeLabel(e.label)));
      return [...out.values()].filter((a) => !signed.has(a.labelKey) && !madeForUs.has(a.labelKey) && !notOurs(a.labelKey, a.origin)).slice(0, MAX_ANSWERS);
    },
  };
}

/**
 * Rows stored before "typed" existed say "you" for anything a page read saw. One that equals what the rules answer
 * today is the rules', so every rule that trusts the user's own answer does not trust it.
 */
export function demoteRuleCopies(answers: readonly PreparedAnswer[], label: string, ruled: readonly string[] | null): PreparedAnswer[] {
  if (!ruled) return [...answers];
  const key = normalizeLabel(label);
  return answers.map((a) => (a.origin === "you" && !a.typed && a.labelKey === key && sameValues(a.values, ruled) ? { ...a, origin: "rules" as const } : a));
}

export const PREPARED_ID_PREFIX = "prepared:";

export interface PreparedHit extends LearnedHit {
  origin: PreparedOrigin;
  typed?: true | undefined;
  was?: PreparedWas | undefined;
  wrote?: PreparedWrote | undefined;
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
    .map((a) => ({ id: `${PREPARED_ID_PREFIX}${a.labelKey}|${a.kind}`, values: a.values, origin: a.origin, typed: a.typed, was: a.was, wrote: a.wrote }));
  const limit = TYPED.has(q.kind) ? Math.min(MAX_VALUE, q.maxLength ?? MAX_VALUE) : null;
  for (const c of candidates) {
    const hit = resolveStored(q, [c], limit);
    if (hit) return { ...hit, origin: c.origin, ...(c.typed ? { typed: c.typed } : {}), ...(c.was ? { was: c.was } : {}), ...(c.wrote ? { wrote: c.wrote } : {}) };
  }
  return null;
}

/** A replayed answer is reported as whoever wrote it first, not as a "past answer". */
export function relabelReplayed(entry: FillReportEntry, origin: PreparedOrigin, was?: PreparedWas, typed?: boolean, wrote?: PreparedWrote): FillReportEntry {
  if (origin === "ai" || origin === "draft") {
    const base = { ...entry, outcome: origin === "ai" ? ("AI_FILLED" as const) : ("AI_DRAFT" as const), source: "ai" as const };
    if (!wrote) return base;
    return { ...base, from: { ...entry.from, ...wrote }, ...(wrote.vague && wrote.vague.length > 0 ? { flag: "check" as const } : {}) };
  }
  // "you" without proof of typing is never claimed as typed.
  if (origin === "you") return { ...entry, source: "you", ...(typed ? {} : { from: { ...entry.from, again: true as const } }) };
  const source: FillSource = was?.source ?? "saved_answer";
  const from = { ...entry.from, ...(was ? was.from : { again: true as const }) };
  return { ...entry, source, ...(Object.keys(from).length > 0 ? { from } : {}) };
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
