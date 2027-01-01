/**
 * "X-ray": read a whole form before filling it, so the user is asked once for what ApplyOS cannot answer. Pure.
 * Works on question wording, kinds and option texts only. Whether a question is answerable is decided with the SAME
 * rules a run uses (form-field-mapping, learned answers, permissions, cover letter rule, AI blocklist). A run never
 * trusts this: it reads and maps the live form again.
 */
import { isHistoryAddInstruction } from "./employment-history";
import { HELP_MAX } from "./field-help";
import { applyCorrection, ASK_NOTE, BLANK_NOTE, type Correction } from "./corrections";
import { isFollowUpLabel } from "./follow-up";
import { z } from "zod";
import { ackCategories, isSignatureDateLabel, isSignatureLabel } from "./acknowledgments";
import { aiBlockReason, isHindsightQuestion, knownFacts, type AiQuestionKind } from "./ai-answer";
import type { CandidateAnswers } from "./candidate-answers";
import { companyKey } from "./company-match";
import { isCoverLetterField, type CoverLetterMode } from "./cover-letter";
import { REPORT_MAX_OPTIONS, REPORT_OPTION_MAX } from "./fill-report";
import {
  chooseComboboxOption,
  isEeoLabel,
  isSpokenLanguageLabel,
  mapAcknowledgment,
  mapField,
  mapGraduationConfirmation,
  mapRankedCheckboxes,
  matchLanguageOptions,
  matchYesNoOption,
  normalizeLabel,
  type FieldDescriptor,
  type FieldKind,
} from "./form-field-mapping";
import { profileFixFor, yourselfReason, type ProfileFix } from "./handoff-killer";
import { isOneTimeCodeLabel, isSignatureBlockLabel, isUnlabelledField, scrubLabel } from "./label-safety";
import { findLearned, isLearnableQuestion, learnedKindSchema, type LearnedAnswer } from "./learned-answers";
import { isSetupFactQuestion } from "./setup-questions";

export const XRAY_RETENTION_DAYS = 30;
export const XRAY_DAILY_LIMIT = 40;
export const XRAY_LOOK_TIMEOUT_MS = 120_000;
/**
 * A read that has not finished by now no longer holds its application back. On one runner, with ~5 minute runs taking
 * turns with 2 minute reads, five new applications need about 25 minutes (worker/xray/turns.test.ts).
 */
export const XRAY_PENDING_MAX_MS = 30 * 60_000;
export const DEFAULT_XRAY_WAIT_MINUTES = 30;
export const MAX_XRAY_WAIT_MINUTES = 240;
export const XRAY_MAX_QUESTIONS = 200;
export const XRAY_LABEL_MAX = 2000;
export const xrayWaitSchema = z.coerce.number().int().min(0).max(MAX_XRAY_WAIT_MINUTES);

export const xrayQuestionSchema = z.object({
  label: z.string().min(1).max(XRAY_LABEL_MAX),
  kind: z.enum(["text", "textarea", "email", "tel", "url", "date", "select", "radio", "yesno", "combobox", "checkbox", "checkboxes", "file", "unknown"]),
  options: z.array(z.string().max(REPORT_OPTION_MAX)).max(REPORT_MAX_OPTIONS),
  required: z.boolean(),
  multi: z.boolean().optional(),
  /** The description under the question (page text). */
  help: z.string().max(HELP_MAX).optional(),
  /** In the form's voluntary self-identification part. */
  eeo: z.boolean().optional(),
  /** 1 = the first page; null = a later page or unknown. */
  page: z.number().int().positive().nullable(),
  /** "now": read from this form. "before": asked by an earlier form on the same site. */
  seen: z.enum(["now", "before"]),
});
export type XrayQuestion = z.infer<typeof xrayQuestionSchema>;
export const xrayQuestionsSchema = z.array(xrayQuestionSchema).max(XRAY_MAX_QUESTIONS);

export type XrayCoverage = "complete" | "first_page" | "remembered" | "not_readable";
export type XrayCode = "CAPTCHA" | "SIGN_IN" | "BLOCKED" | "NO_FORM" | "SITE_NOT_READ" | "LIMIT" | "PRIVACY_NOTICE" | "TIMEOUT" | "ERROR";

const CODE_WORDS: Readonly<Record<XrayCode, string>> = {
  CAPTCHA: "The site asks for a CAPTCHA first",
  SIGN_IN: "The form is behind a sign-in",
  BLOCKED: "The site blocked the look",
  NO_FORM: "No form was found on the page",
  SITE_NOT_READ: "ApplyOS never reads this site",
  PRIVACY_NOTICE: "The site asks you to agree to its privacy notice first",
  LIMIT: "Today's limit for reading forms is used up",
  TIMEOUT: "The page took too long",
  ERROR: "The page couldn't be read",
};

export const xrayReason = (code: string | null | undefined): string | null => (code && code in CODE_WORDS ? CODE_WORDS[code as XrayCode] : null);

/** What the form read covered, in plain words. */
export function coverageWords(coverage: XrayCoverage | null, code: string | null): string {
  const why = xrayReason(code);
  if (coverage === "complete") return "Whole form read";
  if (coverage === "first_page") return "First page only";
  if (coverage === "remembered") return `Remembered from earlier forms${why ? `. ${why}` : ""}`;
  return why ?? "Couldn't be read ahead";
}

/** Sites that are never opened for a look. */
const NEVER_READ = ["linkedin.com", "lnkd.in", "indeed.com", "wellfound.com", "angel.co", "workatastartup.com"];

export function neverRead(url: string): boolean {
  if (!URL.canParse(url)) return true;
  const host = new URL(url).hostname.toLowerCase();
  return NEVER_READ.some((d) => host === d || host.endsWith(`.${d}`));
}

/** A new, ordinary application: not fast lane ("Do it now", first hour), not a retry, not reopened. */
export function xrayEligible(a: { enabled: boolean; fastLane: boolean; attemptCount: number; startedAt: Date | null; url: string }): boolean {
  return a.enabled && !a.fastLane && a.attemptCount === 0 && a.startedAt === null && !neverRead(a.url);
}

/** What goes into a stored question; null = nothing worth keeping. Never a value. */
export function cleanQuestion(q: {
  label: string;
  kind: string;
  required: boolean;
  options?: readonly string[] | undefined;
  multi?: boolean | undefined;
  eeo?: boolean | undefined;
  help?: string | undefined;
  page: number | null;
  seen: "now" | "before";
}): XrayQuestion | null {
  const label = scrubLabel(q.label.replace(/\s+/g, " ").trim()).slice(0, XRAY_LABEL_MAX);
  if (normalizeLabel(label) === "" || isUnlabelledField(label)) return null;
  const kind = xrayQuestionSchema.shape.kind.safeParse(q.kind).data ?? "unknown";
  const options = q.options ?? [];
  // A partial list would hide the right answer, so a long one is left out.
  const whole = options.length <= REPORT_MAX_OPTIONS && options.every((o) => o.length <= REPORT_OPTION_MAX && scrubLabel(o) === o);
  return {
    label, kind, required: q.required, page: q.page, seen: q.seen,
    options: whole ? [...options] : [],
    ...(q.multi ? { multi: true } : {}),
    ...(q.eeo ? { eeo: true } : {}),
    ...(q.help?.trim() ? { help: scrubLabel(q.help.replace(/\s+/g, " ").trim()).slice(0, HELP_MAX) } : {}),
  };
}

/** What the look found, plus remembered questions the look did not see. */
export function mergeRemembered(found: readonly XrayQuestion[], remembered: readonly XrayQuestion[]): XrayQuestion[] {
  const known = new Set(found.map((q) => normalizeLabel(q.label)));
  const out = [...found];
  for (const q of remembered) {
    const key = normalizeLabel(q.label);
    if (known.has(key)) continue;
    known.add(key);
    out.push(q);
  }
  return out.slice(0, XRAY_MAX_QUESTIONS);
}

// ---------- what can be answered ----------

export interface AnswerContext {
  answers: CandidateAnswers;
  learned: readonly LearnedAnswer[];
  aiOn: boolean;
  hasResume: boolean;
  /** Real voluntary self-identification answers were consented to. */
  eeoConsented: boolean;
  coverMode: CoverLetterMode;
  company: string;
  /** "This is wrong" corrections: they speak before anything else. */
  corrections?: readonly Correction[] | undefined;
}

export type QuestionStatus =
  /** A saved answer covers it. */
  | { status: "ready" }
  /** ApplyOS will write or pick it during the run. */
  | { status: "draft" }
  /** The user can answer it now, once. */
  | { status: "ask"; scope: "shared" | "company" }
  /** Done on the form, or settled by a setting. */
  | { status: "yours"; reason: string; fix?: ProfileFix }
  /** Optional and unanswered: left blank. */
  | { status: "skip" };

/** Wording that ties a question to the employer that asked it. */
const THIS_JOB_RE = /\b(our|this (role|position|job|team|company|opportunity))\b/;

/** Does the label name this company, however it is spaced? */
export function namesCompany(label: string, company: string): boolean {
  const key = companyKey(company);
  if (key.length < 3) return false;
  const words = normalizeLabel(label).split(" ");
  return words.some((_, i) => [1, 2, 3, 4].some((n) => companyKey(words.slice(i, i + n).join(" ")) === key));
}

function descriptor(q: XrayQuestion, kind: FieldKind): FieldDescriptor {
  return {
    key: "xray", label: q.label, kind, required: q.required,
    ...(q.options.length > 0 ? { options: q.options } : {}),
    ...(q.multi ? { multi: true } : {}),
    ...(q.eeo ? { eeoSection: true } : {}),
    ...(q.help ? { help: q.help } : {}),
  };
}

/** Would the rules fill it? The same calls the fillers make. */
function ruled(q: XrayQuestion, a: CandidateAnswers): boolean {
  if (q.kind === "checkboxes") {
    const graduation = mapGraduationConfirmation({ ...q, kind: "checkboxes" }, a.educationEnd);
    const found = graduation ?? mapAcknowledgment({ ...q, kind: "checkboxes" }, a) ?? mapRankedCheckboxes(q, a);
    if (found) return found.kind === "VALUE";
    return isSpokenLanguageLabel(q.label) && matchLanguageOptions(q.options, a.languages ?? []).length > 0;
  }
  if (q.kind === "file") return false;
  const kind: FieldKind = q.kind === "yesno" ? "radio" : q.kind === "date" ? "text" : q.kind;
  if (kind === "radio" && q.options.length === 0) {
    return mapField(descriptor({ ...q, options: ["Yes", "No"] }, kind), a, null).kind === "VALUE";
  }
  // A menu whose options are known is checked against them; one that only opens on the page takes the rule's text.
  if (kind === "combobox" && q.options.length > 0) {
    if (mapField(descriptor(q, "select"), a, null).kind === "VALUE") return true;
    const result = mapField(descriptor(q, "combobox"), a, null);
    if (result.kind !== "VALUE") return false;
    if (result.choose || result.pick || result.school || Array.isArray(result.value)) return true;
    if (typeof result.value === "boolean") return matchYesNoOption(q.options, result.value) !== null;
    return [result.value, ...(result.alt ?? [])].some((v) => chooseComboboxOption(q.options, v, result.hints ?? [], result.match) !== null);
  }
  const result = mapField(descriptor(q, kind), a, null);
  return result.kind === "VALUE" || result.kind === "FILE";
}

const AI_KINDS: ReadonlySet<string> = new Set(["text", "textarea", "select", "radio", "yesno", "combobox", "checkboxes"]);
const PERMISSIONS: ProfileFix = { field: "Permissions", href: "/setup/permissions" };
const SETUP: ProfileFix = { field: "Setup", href: "/setup" };

export function questionStatus(q: XrayQuestion, c: AnswerContext): QuestionStatus {
  const skipOr = (s: QuestionStatus): QuestionStatus => (q.required ? s : { status: "skip" });
  const cover = isCoverLetterField({ label: q.label, kind: q.kind });
  if (cover) {
    if (c.coverMode === "off") return skipOr({ status: "yours", reason: "Cover letters are switched off", fix: { field: "Cover letters", href: "/profile?tab=automation" } });
    if (!q.required && c.coverMode !== "always_when_offered") return { status: "skip" };
    return { status: "draft" };
  }
  if (q.kind === "file") {
    if (!/\b(resume|cv|curriculum vitae)\b/.test(normalizeLabel(q.label))) return skipOr({ status: "yours", reason: "Attachments are yours to add" });
    return c.hasResume ? { status: "ready" } : skipOr({ status: "yours", reason: "No resume uploaded yet", fix: { field: "Resume", href: "/profile?tab=experience" } });
  }
  const corrected = applyCorrection({ label: q.label, kind: q.kind, options: q.options, multi: q.multi, eeoSection: q.eeo }, c.corrections ?? []);
  if (corrected) {
    if (corrected.do === "answer") return { status: "ready" };
    return skipOr({ status: "yours", reason: corrected.do === "ask" ? ASK_NOTE : BLANK_NOTE });
  }
  if (q.eeo || isEeoLabel(q.label)) {
    if (c.eeoConsented) return { status: "ready" };
    return skipOr({ status: "yours", reason: "Voluntary self-identification is always yours", fix: { field: "Self-identification", href: "/profile?tab=answers" } });
  }
  // A follow-up waits for the answer above it (follow-up.ts): nothing is promised or drafted ahead.
  if (isFollowUpLabel(q.label)) return skipOr({ status: "yours", reason: "Depends on the question before it" });
  // Answered at run time, once the saved jobs are on the form (the Greenhouse filler).
  if (isHistoryAddInstruction(q.label) && (c.answers.history?.work.length ?? 0) > 0) return { status: "ready" };
  if (ruled(q, c.answers)) return { status: "ready" };
  if (findLearned({ label: q.label, kind: q.kind, options: q.options, multi: q.multi }, c.learned)) return { status: "ready" };
  if (!q.required) return { status: "skip" };

  const signature = isSignatureLabel(q.label) || isSignatureDateLabel(q.label) || isSignatureBlockLabel(q.label);
  if (isOneTimeCodeLabel(q.label)) return { status: "yours", reason: "A one-time code is typed on the site" };
  if (signature) return { status: "yours", reason: "Signatures are yours", fix: PERMISSIONS };
  if (c.aiOn && AI_KINDS.has(q.kind)) {
    const kind = q.kind as AiQuestionKind;
    if (!isHindsightQuestion(q.label) && !isSetupFactQuestion(q.label) && aiBlockReason({ label: q.label, kind, ...(q.options.length > 0 ? { options: q.options } : {}), ...(q.help ? { help: q.help } : {}) }, knownFacts(c.answers)) === null) return { status: "draft" };
  }

  const company = namesCompany(q.label, c.company);
  const thisJob = THIS_JOB_RE.test(normalizeLabel(q.label));
  const learnable = learnedKindSchema.safeParse(q.kind);
  const needsOptions = q.kind === "select" || q.kind === "radio" || q.kind === "checkboxes";
  const answerable =
    learnable.success && !q.label.endsWith("…") && scrubLabel(q.label) === q.label && !q.label.includes("[") &&
    !(needsOptions && q.options.length === 0) && isLearnableQuestion({ label: q.label, kind: q.kind, options: q.options });
  if (answerable) {
    // "Our product" means another product at the next company: that answer must not travel.
    if (thisJob && !company) return { status: "yours", reason: "About this job only" };
    return { status: "ask", scope: company ? "company" : "shared" };
  }
  const fix = profileFixFor(q.label, c.answers);
  if (fix) return { status: "yours", reason: "Add it once and ApplyOS fills it", fix };
  if (ackCategories({ label: q.label, options: q.options }).length > 0) {
    return { status: "yours", reason: "Agreements are yours unless you switch the permission on", fix: PERMISSIONS };
  }
  if (isSetupFactQuestion(q.label)) return { status: "yours", reason: "A saved answer would cover this", fix: SETUP };
  return { status: "yours", reason: yourselfReason({ label: q.label, kind: q.kind, options: q.options }) };
}

export interface XraySummary {
  /** Questions that matter: everything not left blank. */
  total: number;
  /** Covered by a saved answer or written by ApplyOS. */
  ready: number;
  ask: number;
  yours: number;
}

export function summarize(statuses: readonly QuestionStatus[]): XraySummary {
  const count = (...s: QuestionStatus["status"][]) => statuses.filter((x) => s.includes(x.status)).length;
  const ready = count("ready", "draft");
  const ask = count("ask");
  const yours = count("yours");
  return { total: ready + ask + yours, ready, ask, yours };
}

// ---------- holding a run ----------

export interface XrayGateRow {
  state: "QUEUED" | "LOOKING" | "DONE" | "FAILED";
  requestedAt: Date;
  waitUntil: Date | null;
  releasedAt: Date | null;
}

export type XrayGate = { action: "go"; release: boolean } | { action: "wait"; ms: number };

const GATE_LOOK_MS = 5000;
const GATE_ANSWER_MS = 15_000;

/** Every way out of a read ends in "go": nothing here can keep an application for good. */
export function xrayGate(row: XrayGateRow, asks: number, waitMinutes: number, now: Date): XrayGate {
  const go: XrayGate = { action: "go", release: row.releasedAt === null };
  if (row.releasedAt) return go;
  if (row.state === "FAILED") return go;
  if (row.state !== "DONE") {
    return now.getTime() - row.requestedAt.getTime() >= XRAY_PENDING_MAX_MS ? go : { action: "wait", ms: GATE_LOOK_MS };
  }
  if (asks === 0 || waitMinutes <= 0 || !row.waitUntil || now.getTime() >= row.waitUntil.getTime()) return go;
  return { action: "wait", ms: Math.min(GATE_ANSWER_MS, row.waitUntil.getTime() - now.getTime()) };
}
