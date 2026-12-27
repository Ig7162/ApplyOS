/**
 * "Just the question": the one-question-per-screen view of what a run left to the user. Pure. What may be answered here
 * is exactly "Inline fixes" (inline-fix.ts) plus ONE narrow, user-approved exception: a lone consent box of this one
 * form, ticked by an explicit tap (consentTick). Nothing here widens what the AI, learned answers or grouping see.
 */
import { hasHardTerms } from "./field-help";
import { ackCategories, isSignatureDateLabel, isSignatureLabel } from "./acknowledgments";
import { DEMOGRAPHIC_RE, REPORT_LABEL_MAX, SECRET_RE, type FillReportEntry } from "./fill-report";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";
import { answerFix, isAnswered, prefillValues, type InlineFix } from "./inline-fix";
import { MAPPING_LABEL_MAX } from "./label-cap";
import { isOneTimeCodeLabel, isSignatureBlockLabel, isUnlabelledField } from "./label-safety";
import { classifySetupQuestion } from "./setup-questions";

/** The only value a FILL_FIELD signal may carry for a lone consent box. */
export const CONSENT_VALUE = "I agree";

/** Read on the form itself, never ticked from here. */
const NEVER_TICK_RE =
  /arbitrat|background|consumer report|credit (check|report)|drug (test|screen)|signature|\be ?sign|\bsign(s|ed|ing)?\b|electronic(ally)? (record|transaction)|\bwaiv|class action|jury trial|non ?compet|investigat|release (of )?(all )?(claims|liability)/;
const CAPTCHA_RE = /captcha|not a robot|verify you are human/;
const ID_RE = /\b(passport|drivers? licen[cs]e number|national id\w*|government id\w*|tax id\w*|social insurance)\b/;
const SIGN_IN_RE = /\b(sign ?in|log ?in|username)\b/;

export interface ConsentTick {
  /** The exact, whole wording of the box. */
  wording: string;
}

/**
 * The box the user may tick here for this one form, or null. Never for arbitration, background-check or signature
 * wording, self-ID, or a wording that may have been cut.
 */
export function consentTick(e: FillReportEntry, all: readonly FillReportEntry[] = [e]): ConsentTick | null {
  if (e.kind !== "checkbox" || !e.required || e.source === "eeo" || (e.outcome !== "NEEDS_YOU" && e.outcome !== "FAILED")) return null;
  const wording = e.wording ?? e.label;
  // A cut wording cannot be shown whole, so it cannot be agreed to here.
  if (wording.endsWith("…") || wording.length >= MAPPING_LABEL_MAX - 10) return null;
  if (e.label.endsWith("…") && (e.wording === undefined || e.wording.length <= REPORT_LABEL_MAX)) return null;
  if (e.help && hasHardTerms(e.help)) return null;
  const n = normalizeLabel(wording);
  if (n === "" || isUnlabelledField(wording) || isSignatureBlockLabel(wording) || isSignatureLabel(wording) || isSignatureDateLabel(wording)) return null;
  // Raw and normalized: a hyphen must not hide "e-sign" or "non-compete".
  if (NEVER_TICK_RE.test(n) || NEVER_TICK_RE.test(wording.toLowerCase().replace(/-/g, " "))) return null;
  if (CAPTCHA_RE.test(n) || isEeoLabel(wording) || DEMOGRAPHIC_RE.test(n) || SECRET_RE.test(n)) return null;
  if (ackCategories({ label: wording }).some((c) => c === "ARBITRATION" || c === "BACKGROUND_CHECK_CONSENT" || c === "ESIGNATURE" || c === "DEMOGRAPHIC_CONSENT")) return null;
  if (all.filter((other) => other.label === e.label).length > 1) return null;
  return { wording };
}

export interface AskLink {
  href: string;
  label: string;
}

/** Why a question cannot be answered here, in plain words, and where a standing answer would go. */
export function blockedHere(e: FillReportEntry): { why: string; link?: AskLink } {
  const text = e.wording ?? e.label;
  const n = normalizeLabel(text);
  const acks = ackCategories({ label: text });
  const permission: AskLink = { href: "/setup/permissions", label: "Set a permission for next time" };
  if (CAPTCHA_RE.test(n)) return { why: "Only you can pass this check, on the page itself." };
  if (e.kind === "password" || SECRET_RE.test(n) || ID_RE.test(n) || isOneTimeCodeLabel(text) || SIGN_IN_RE.test(n)) {
    return { why: "Passwords, codes and ID numbers are typed straight into the site, never here." };
  }
  if (acks.includes("DEMOGRAPHIC_CONSENT")) return { why: "This consent is given on the form itself.", link: permission };
  if (e.source === "eeo" || isEeoLabel(text) || DEMOGRAPHIC_RE.test(n)) return { why: "Self-identification questions are answered on the form itself." };
  if (isSignatureLabel(text) || isSignatureDateLabel(text) || isSignatureBlockLabel(text)) return { why: "A signature has to be yours, on the form itself.", link: permission };
  if (acks.includes("ARBITRATION")) return { why: "An arbitration agreement is read and accepted on the form itself.", link: permission };
  if (acks.includes("BACKGROUND_CHECK_CONSENT")) return { why: "Background check consent is given on the form itself." };
  if (e.kind === "file") return { why: "A file has to be attached on the form itself." };
  if (acks.length > 0) return { why: "This agreement is accepted on the form itself.", link: permission };
  const setup = classifySetupQuestion(text) ? { href: "/setup", label: "Save an answer for next time" } : undefined;
  return { why: "This one can only be answered on the form itself.", ...(setup ? { link: setup } : {}) };
}

export type AskControl =
  | { type: "buttons" | "multi"; options: string[] }
  | { type: "input"; input: "text" | "textarea" | "url" | "email" | "tel" | "date"; numeric: boolean }
  | { type: "consent" }
  | { type: "blocked"; why: string; link?: AskLink | undefined }
  /** Already answered and not changeable here. */
  | { type: "none" };

export interface AskQuestion {
  /** The report label: the key every action takes. */
  label: string;
  /** The question in full. */
  text: string;
  /** The description under it on the form. */
  help?: string | undefined;
  /** Why it is the user's, in plain words. */
  note?: string | undefined;
  status: "open" | "saved" | "failed" | "busy";
  control: AskControl;
  /** The answer on record, when it is whole and unmasked. */
  value: string[];
  /** A picture of this part of the page. */
  crop?: string | undefined;
}

const NUMERIC_RE = /\b(gpa|grade point|how many|years of|salary|zip|zipcode|postal)\b/;

function controlFor(fix: InlineFix, label: string): AskControl {
  if (fix.input === "select") return { type: "buttons", options: fix.options };
  if (fix.input === "checklist") return { type: "multi", options: fix.options };
  return { type: "input", input: fix.input, numeric: fix.input === "text" && NUMERIC_RE.test(normalizeLabel(label)) };
}

/** Required fields left to the user, plus those the user has answered since (so "2 of 3" holds). Report order. */
export function buildQuestions(entries: readonly FillReportEntry[], o: { prepared: boolean; demo?: boolean }): AskQuestion[] {
  return entries
    .filter((e) => e.required && (e.outcome === "NEEDS_YOU" || e.outcome === "FAILED" || (e.source === "you" && isAnswered(e))))
    .map((e) => {
      const answered = isAnswered(e);
      // Saved for the next run: a consent is never "filled" until the box is ticked.
      const granted = e.kind === "checkbox" && e.fix?.state === "SAVED";
      const status = e.fix?.state === "FAILED" ? "failed" : e.fix?.state === "BUSY" ? "busy" : answered || granted ? "saved" : "open";
      const fix = o.demo ? null : answerFix(e, entries, o.prepared);
      const consent = !o.demo && consentTick(e, entries) !== null;
      const control: AskControl = o.demo
        ? { type: "blocked", why: "Demo mode is on, so answering is off." }
        : consent
          ? // With no form open it is a one-time permission for the next run (db/consent-grants.ts).
            granted
            ? { type: "none" }
            : { type: "consent" }
          : fix
            ? controlFor(fix, e.label)
            : answered
              ? { type: "none" }
              : { type: "blocked", ...blockedHere(e) };
      return { label: e.label, text: e.wording ?? e.label, ...(e.help ? { help: e.help } : {}), ...(status !== "saved" && e.note ? { note: e.note } : {}), status, control, value: answered && fix ? prefillValues(e, fix) : [] };
    });
}

/** Whether at least one question can be answered on the question screen (where a push should lead). */
export const answerableHere = (entries: readonly FillReportEntry[]): boolean =>
  buildQuestions(entries, { prepared: false }).some((q) => q.status !== "saved" && q.control.type !== "blocked");

/**
 * A newer read of the report over what is on screen: the order stays, so nothing jumps. A question that left the list
 * was answered on the page itself.
 */
export function mergeQuestions(shown: readonly AskQuestion[], next: readonly AskQuestion[]): AskQuestion[] {
  const byLabel = new Map(next.map((q) => [q.label, q]));
  const kept = shown.map((q) => {
    const now = byLabel.get(q.label);
    return now ? { ...now, crop: q.crop ?? now.crop } : { ...q, status: "saved" as const, control: { type: "none" as const } };
  });
  const have = new Set(shown.map((q) => q.label));
  return [...kept, ...next.filter((q) => !have.has(q.label))];
}

export const openCount = (questions: readonly AskQuestion[]): number => questions.filter((q) => q.status !== "saved").length;

/** The first unanswered question, or the end screen when there is none. */
export const startIndex = (questions: readonly AskQuestion[]): number => {
  const at = questions.findIndex((q) => q.status !== "saved");
  return at < 0 ? questions.length : at;
};

/** `?q=2` -> index 1, held inside the list (its length is the end screen). */
export function indexFromSearch(search: string, fallback: number, total: number): number {
  const n = Number(new URLSearchParams(search).get("q"));
  return Number.isInteger(n) && n >= 1 ? Math.min(n - 1, total) : fallback;
}

/** The next application waiting on the user after `current`: `ids` are in the order they should be handled. */
export function nextJob(ids: readonly string[], current: string): string | null {
  const at = ids.indexOf(current);
  const rest = at < 0 ? ids : [...ids.slice(at + 1), ...ids.slice(0, at)];
  return rest.find((id) => id !== current) ?? null;
}
