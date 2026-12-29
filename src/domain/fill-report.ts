import { HELP_MAX } from "./field-help";
import { MAPPING_LABEL_MAX } from "./label-cap";
import { isExperienceYearsLabel } from "./experience-answers";
import { z } from "zod";
import { ACK_DESCRIPTIONS, ackCategories, isDemographicConsentLabel } from "./acknowledgments";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";
import { classifyScreeningQuestion, isPrivateScreeningLabel } from "./saved-screening";
import { isTextingQuestion } from "./texting";
import { isScreenOut } from "./preamble";
import { isHomeAddressLabel } from "./home-address";
import { isEmployerAddressLabel } from "./employer-details";

/**
 * The review report: what a run filled, shown to the user before they press Submit. Pure. Entries hold personal data:
 * never log them. Every value goes through `sanitizeReportValue`; build entries with `reportEntry`.
 */

export const REPORT_LABEL_MAX = 200;
export const REPORT_VALUE_MAX = 1000;
/** AI answers are shown in full so the user can read them; a 150-word draft can pass 1000 characters. */
export const REPORT_AI_VALUE_MAX = 2000;
export const REPORT_MAX_ENTRIES = 300;
export const REPORT_MAX_OPTIONS = 60;
export const REPORT_OPTION_MAX = 300;

export const fillOutcomeSchema = z.enum(["FILLED", "AI_FILLED", "AI_DRAFT", "SKIPPED", "NEEDS_YOU", "FAILED", "AUTO_ACK"]);
export const fillSourceSchema = z.enum(["profile", "saved_answer", "past_answer", "eeo", "ai", "page", "you", "none"]);
export type FillOutcome = z.infer<typeof fillOutcomeSchema>;
export type FillSource = z.infer<typeof fillSourceSchema>;

/** How the last inline fix of this field ended (domain/inline-fix.ts). `at` names the request it answers. */
const fixSchema = z.object({ state: z.enum(["FILLED", "FAILED", "BUSY", "SAVED"]), at: z.string().max(40) });
export type FixMark = z.infer<typeof fixSchema>;

const fromText = z.string().max(200);
export const BASIS_MAX = 5;
export const VAGUE_MAX = 5;
/** Where the answer came from, recorded at fill time (answer-source.ts words it). All optional: old reports still read. */
export const answerFromSchema = z.object({
  /** The rule that answered (form-field-mapping.ts). */
  rule: z.string().max(40).optional(),
  /** The /setup question it matched, in our words. */
  ask: fromText.optional(),
  /** The wording it was read as: the intent classifier's or a preamble's one question. */
  readAs: fromText.optional(),
  /** The saved answer that a differently worded option was matched to. */
  closest: fromText.optional(),
  /** When (and where) the user typed the learned answer. */
  typed: z.object({ company: z.string().max(100).optional(), on: z.string().max(10) }).optional(),
  /** Replayed from this application's parked form, and the user typed it. */
  earlier: z.literal(true).optional(),
  /** Replayed from this application's parked form, where ApplyOS wrote it and how it was chosen was not kept. */
  again: z.literal(true).optional(),
  /** The user's own correction ("This is wrong"). */
  corrected: z.literal(true).optional(),
  /** The page already held something else than the saved answer. */
  site: z.object({ had: fromText, mine: fromText }).optional(),
  /** Resume uploads: the very file that went up (its storage key), and whether it was written for this job. */
  file: z.object({ tailored: z.boolean(), key: z.string().max(200), company: fromText.optional() }).optional(),
  /** AI essays: the user's facts and the job post's details the model says it used, each found there (draft-basis.ts). Empty = it named none. */
  basis: z.object({ profile: z.array(fromText).max(BASIS_MAX), posting: z.array(fromText).max(BASIS_MAX) }).optional(),
  /** AI essays: phrases the user's own words do not show (vague-claims.ts). */
  vague: z.array(fromText).max(VAGUE_MAX).optional(),
});
export type AnswerFrom = z.infer<typeof answerFromSchema>;

export const fillReportEntrySchema = z.object({
  label: z.string().max(REPORT_LABEL_MAX),
  kind: z.string().max(40),
  required: z.boolean(),
  outcome: fillOutcomeSchema,
  source: fillSourceSchema,
  value: z.string().max(REPORT_AI_VALUE_MAX).optional(),
  /** How sure the model was of a choice. Held in memory for the auto-submit gate only: `reportEntry` drops it, so it is never stored. */
  confidence: z.enum(["high", "medium", "low"]).optional(),
  /** The whole question, when \`label\` had to be cut: shown on the "Just the question" screen. */
  wording: z.string().max(MAPPING_LABEL_MAX).optional(),
  /** The description under the question (page text). */
  help: z.string().max(HELP_MAX).optional(),
  /** Option texts of a choice field (page text, never an answer). */
  options: z.array(z.string().max(REPORT_OPTION_MAX)).max(REPORT_MAX_OPTIONS).optional(),
  fix: fixSchema.optional(),
  /** An answer the model was not highly sure of: shown as "Check this", and never submitted automatically. */
  flag: z.literal("check").optional(),
  /** The rule was reached by classifying the question's wording (question-intent.ts). */
  intent: z.boolean().optional(),
  /** The saved answer was matched to an option worded differently (option-equivalence.ts). */
  matched: z.literal("equivalence").optional(),
  /** The user's typed signature, or its date, was put here (the disability form's boxes). Never submitted automatically. */
  signed: z.literal(true).optional(),
  /** Why the field was deliberately left alone, in our words. */
  note: z.string().max(120).optional(),
  from: answerFromSchema.optional(),
});
export type FillReportEntry = z.infer<typeof fillReportEntrySchema>;
export const fillReportEntriesSchema = z.array(fillReportEntrySchema).max(REPORT_MAX_ENTRIES);

export interface ReportValueInput {
  label: string;
  kind: string;
  outcome: FillOutcome;
  source: FillSource;
  value?: string | readonly string[] | undefined;
}

export const DEMOGRAPHIC_RE = /\b(sex|lgbtq?\w*|date of birth|birth date|birthday|age)\b/;
export const SECRET_RE = /\b(password|passcode|ssn|social security)\b/;
const PHONE_LABEL_RE = /\b(phone|mobile|telephone|cell)\b/;
const EMAIL_RE = /([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const PHONE_SHAPE_RE = /^\+?[\d\s().-]{10,}$/;
const EMBEDDED_PHONE_RE = /(?<![\w/])\+?\d{0,3}[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?![\w/])/g;

const maskPhone = (value: string): string => `***${value.replace(/\D/g, "").slice(-4)}`;
const truncate = (value: string, max: number): string => (value.length <= max ? value : `${value.slice(0, max - 1)}…`);

/** The only way a value may enter a report. Undefined = show no value. Safe to apply twice. */
export function sanitizeReportValue(input: ReportValueInput): string | undefined {
  const label = normalizeLabel(input.label);
  if (input.source === "eeo" || isEeoLabel(input.label) || DEMOGRAPHIC_RE.test(label)) return undefined;
  if (input.kind === "password" || SECRET_RE.test(label) || isPrivateScreeningLabel(input.label)) return undefined;
  let value = (typeof input.value === "string" ? input.value : (input.value ?? []).join("; ")).trim();
  if (value === "") return undefined;

  // The street address and county are shown only as filled.
  // The same for where a past employer is.
  if (isHomeAddressLabel(input.label) || isEmployerAddressLabel(input.label)) return "***";
  if (input.kind === "file") return truncate(value.split(/[\\/]/).pop() ?? "", REPORT_LABEL_MAX) || undefined;
  if (input.kind === "tel" || PHONE_SHAPE_RE.test(value)) return maskPhone(value);
  // A phone question answered in free text ("yes, 910...") is masked too; "Mobile Developer experience: yes" is not.
  if (PHONE_LABEL_RE.test(label) && value.replace(/\D/g, "").length >= 7) return maskPhone(value);
  value = value
    .replace(EMAIL_RE, (_, local: string, domain: string) => `${local.slice(0, 1)}***@${domain}`)
    .replace(EMBEDDED_PHONE_RE, (phone) => ` ${maskPhone(phone)}`)
    .trim();
  const ai = input.outcome === "AI_DRAFT" || input.outcome === "AI_FILLED";
  return truncate(value, ai ? REPORT_AI_VALUE_MAX : REPORT_VALUE_MAX);
}

/** A validated, sanitized entry. Every filler builds its entries with this. */
/** The note on a written question the model was asked and could not answer honestly from the candidate's data. */
export const UNKNOWN_ABOUT_YOU = "ApplyOS doesn't know this about you. Answer it in a sentence or two.";

export function reportEntry(input: ReportValueInput & { required: boolean; options?: string[] | undefined; fix?: FixMark | undefined; intent?: boolean | undefined; matched?: "equivalence" | undefined; flag?: "check" | undefined; signed?: boolean | undefined; wording?: string | undefined; help?: string | undefined; note?: string | undefined; from?: AnswerFrom | undefined }): FillReportEntry {
  // An entry read back has a cut label; its whole question is in `wording`, and saving it again must keep it.
  const full = (input.wording ?? input.label).replace(/\s+/g, " ").trim();
  const label = truncate(full, REPORT_LABEL_MAX);
  const open = input.required && (input.outcome === "NEEDS_YOU" || input.outcome === "FAILED" || input.source === "you");
  // A rule only ever fills an agreement when the user opted in, so say so: the review lists these apart.
  // The demographic-data consent reads as EEO to the fillers, but what was done is an agreement.
  const byRule = input.source === "saved_answer" || input.source === "profile" || (input.source === "eeo" && isDemographicConsentLabel(input.label));
  // "Name" and "Date" say nothing about signing, so the filler does.
  const matched = !input.signed && input.outcome === "FILLED" && byRule ? ackCategories({ label: input.label }) : [];
  // Marketing and background checks are never accepted for the user, and texting, the screening questions and any "No"
  // are saved answers: each is reported as what was answered, never as an agreement made for them.
  const answered =
    matched.length > 0 &&
    (matched.some((c) => c === "MARKETING_OPT_IN" || c === "BACKGROUND_CHECK_CONSENT") ||
      isTextingQuestion(input.label) ||
      classifyScreeningQuestion(input.label) !== null ||
      String(input.value).trim().toLowerCase() === "no");
  const acks = input.signed ? ["ESIGNATURE" as const] : answered ? [] : matched;
  const source = acks.length > 0 || answered ? ("saved_answer" as const) : input.source;
  const value = sanitizeReportValue(acks.length > 0 ? { ...input, source: input.signed ? ("saved_answer" as const) : input.source, value: `Acknowledged automatically: ${acks.map((c) => ACK_DESCRIPTIONS[c]).join(", ")}` } : input);
  // Worked out from the job dates rather than saved by the user: theirs to glance at.
  const derived = input.outcome === "FILLED" && (input.source === "profile" || input.source === "saved_answer") && isExperienceYearsLabel(input.label);
  const flag = input.flag ?? (derived ? ("check" as const) : undefined);
  return {
    label,
    ...((open || isScreenOut(full)) && full !== label && full.length <= MAPPING_LABEL_MAX ? { wording: full } : {}),
    ...(input.help ? { help: input.help.slice(0, HELP_MAX) } : {}),
    kind: input.kind.slice(0, 40),
    required: input.required,
    outcome: acks.length > 0 ? "AUTO_ACK" : input.outcome,
    source,
    ...(value !== undefined ? { value } : {}),
    ...(input.options && input.outcome !== "SKIPPED" && acks.length === 0 && input.source !== "eeo" && !isEeoLabel(input.label) ? { options: input.options } : {}),
    ...(input.fix ? { fix: input.fix } : {}),
    ...(input.intent ? { intent: true } : {}),
    ...(input.matched ? { matched: input.matched } : {}),
    ...(flag && acks.length === 0 ? { flag } : {}),
    ...(input.signed ? { signed: true as const } : {}),
    ...(input.note ? { note: input.note.slice(0, 120) } : {}),
    ...cleanFrom(input),
  };
}

/** The values inside `from` pass the same sanitizer as the answer itself; a hidden one takes its line with it. */
function cleanFrom(input: ReportValueInput & { from?: AnswerFrom | undefined }): { from?: AnswerFrom } {
  if (!input.from) return {};
  const { closest, site, basis, vague, ...rest } = input.from;
  const clean = (value: string): string | undefined => {
    const shown = sanitizeReportValue({ label: input.label, kind: input.kind, outcome: "FILLED", source: input.source, value });
    return shown === undefined ? undefined : truncate(shown, 200);
  };
  const c = closest === undefined ? undefined : clean(closest);
  const had = site ? clean(site.had) : undefined;
  const mine = site ? clean(site.mine) : undefined;
  const cleanAll = (values: readonly string[]): string[] => values.flatMap((v) => clean(v) ?? []);
  const from: AnswerFrom = {
    ...rest,
    ...(c !== undefined ? { closest: c } : {}),
    ...(had !== undefined && mine !== undefined ? { site: { had, mine } } : {}),
    ...(basis ? { basis: { profile: cleanAll(basis.profile), posting: cleanAll(basis.posting) } } : {}),
    ...(vague && vague.length > 0 ? { vague: cleanAll(vague) } : {}),
  };
  return Object.values(from).some((v) => v !== undefined) ? { from } : {};
}

const SAVED_ANSWER_RE =
  /\b(sponsor\w*|visa|authori[sz]ed|relocat\w*|salary|compensation|start date|pronouns?|languages?|hear|referr\w*|state|province|previously|former\w*)\b/;

/** Where a rule-made answer came from: a saved application answer or preference, else the profile/resume. */
export function ruleSource(label: string): "saved_answer" | "profile" {
  return SAVED_ANSWER_RE.test(normalizeLabel(label)) ? "saved_answer" : "profile";
}

/** The report outcome for a field nothing was written to. */
export const unfilledOutcome = (required: boolean): FillOutcome => (required ? "NEEDS_YOU" : "SKIPPED");

export interface ReportCounts {
  filled: number;
  ai: number;
  needsYou: number;
  skipped: number;
}
export const reportCountsSchema = z.object({
  filled: z.number().int().nonnegative(),
  ai: z.number().int().nonnegative(),
  needsYou: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});

export interface ReportView {
  /** Required first. */
  needsYou: FillReportEntry[];
  ai: FillReportEntry[];
  filled: FillReportEntry[];
  /** Agreements made for the user; counted as filled. */
  autoAck: FillReportEntry[];
  skipped: FillReportEntry[];
  counts: ReportCounts;
}

export function buildReportView(entries: readonly FillReportEntry[]): ReportView {
  const of = (...outcomes: FillOutcome[]) => entries.filter((e) => outcomes.includes(e.outcome));
  const needsYou = of("NEEDS_YOU", "FAILED").sort((a, b) => Number(b.required) - Number(a.required));
  const ai = of("AI_DRAFT", "AI_FILLED");
  const filled = of("FILLED");
  const skipped = of("SKIPPED");
  const autoAck = of("AUTO_ACK");
  return { needsYou, ai, filled, autoAck, skipped, counts: { filled: filled.length + autoAck.length, ai: ai.length, needsYou: needsYou.length, skipped: skipped.length } };
}

/** Every entry of a report, in the order the review lists them. */
export const allEntries = (view: ReportView): FillReportEntry[] => [...view.needsYou, ...view.ai, ...view.filled, ...view.autoAck, ...view.skipped];

/** Required fields still waiting for the user. */
export const requiredLeft = (view: ReportView): number => view.needsYou.filter((e) => e.required).length;

/** "Needs you" is listed only while something required is left; optional leftovers then count as skipped. */
export function reviewSections(view: ReportView): Pick<ReportView, "needsYou" | "skipped"> {
  return requiredLeft(view) > 0 ? { needsYou: view.needsYou, skipped: view.skipped } : { needsYou: [], skipped: [...view.needsYou, ...view.skipped] };
}

export function formatReportCounts(c: ReportCounts, submitted = false): string {
  const rest = submitted ? "left blank" : `${c.needsYou === 1 ? "needs" : "need"} you`;
  return `${c.filled} filled · ${c.ai} AI · ${c.needsYou} ${rest}`;
}
