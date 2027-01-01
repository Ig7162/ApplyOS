/**
 * "Inline fixes": which report items the user may answer ("Needs you") or change (already answered) in the review panel
 * instead of in the browser, and what of that answer is accepted. Pure. Used by the panel, the Server Action AND the worker. Values are personal data: never
 * log them.
 */
import { z } from "zod";
import { isSignatureDateLabel, isSignatureLabel, ackCategories } from "./acknowledgments";
import { aiBlockReason, isOwnStatement, type AiBlockReason, type AiQuestionKind } from "./ai-answer";
import { reportLabelKey, type RecheckField } from "./fill-recheck";
import { DEMOGRAPHIC_RE, REPORT_MAX_OPTIONS, REPORT_OPTION_MAX, SECRET_RE, type FillReportEntry } from "./fill-report";
import { isEeoLabel, normalizeLabel, isOfficeAttendanceLabel } from "./form-field-mapping";
import { isOneTimeCodeLabel, isSignatureBlockLabel, isUnlabelledField } from "./label-safety";
import { exactOptionIndex } from "./learned-answers";
import { isOwnProfileFact } from "./profile-save";
import { isSecurityCodeLabel } from "./security-code";

export const INLINE_TEXT_MAX = 2000;
export const INLINE_VALUES_MAX = 20;

export interface InlineFix {
  input: "text" | "textarea" | "url" | "email" | "tel" | "date" | "select" | "checklist";
  /** Empty for typed answers. */
  options: string[];
}

/** Not here: file, password, lone checkbox. */
const KINDS: ReadonlySet<string> = new Set(["text", "textarea", "url", "email", "tel", "date", "select", "radio", "combobox", "checkboxes", "yesno"]);
/** Never typed here, whatever else the question asks (a salary question can also ask about clearance). */
const BROWSER_ONLY_RE = /\b(citizen\w*|export control\w*|itar|u s person|sanction\w*|embargo\w*|immigration status|clearance|polygraph)\b/;
const LINK_RE = /\b(linkedin|github|gitlab|portfolio|website|url)\b/;
/** As learned-answers.ts: work authorization and similar are the user's facts; every other block still applies. */
const FACTS = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };

const isLinkLabel = (n: string): boolean => LINK_RE.test(n) && n.split(" ").length <= 8 && !/\b(hear|source)\b/.test(n);

/** Blocked for the AI, but the user's own to type: salary, start date, links, and email or phone boxes. */
function userMayType(reason: AiBlockReason, kind: string, n: string): boolean {
  if (reason === "COMPENSATION" || reason === "DATE") return true;
  if (reason === "COMMITMENT" || reason === "JOB_TERMS" || reason === "EMPLOYER" || reason === "HISTORY") return true;
  return reason === "PERSONAL" && (kind === "email" || kind === "tel" || kind === "url" || isLinkLabel(n));
}

/** Outcomes of a field that holds an answer. AUTO_ACK is an agreement, so it is never changed here. */
export const isAnswered = (e: Pick<FillReportEntry, "outcome">): boolean => e.outcome === "FILLED" || e.outcome === "AI_FILLED" || e.outcome === "AI_DRAFT";

/**
 * The input for a required field still left to the user, or null: the user does it in the browser. `all` is the whole
 * report: two fields sharing a label cannot be told apart on the page.
 */
export function inlineFix(e: FillReportEntry, all: readonly FillReportEntry[] = [e]): InlineFix | null {
  if (!e.required || (e.outcome !== "NEEDS_YOU" && e.outcome !== "FAILED")) return null;
  return allowedFix(e, all);
}

/**
 * The input to "Change" an answer already on the form, required or not. A checkbox group is only changed on a prepared
 * application (its replay starts from a blank form): on a live page boxes are only ever ticked, never unticked.
 */
export function changeFix(e: FillReportEntry, all: readonly FillReportEntry[] = [e], prepared = false): InlineFix | null {
  if (!isAnswered(e) || (!prepared && e.kind === "checkboxes")) return null;
  // A saved answer to something worded as an agreement is changed on /setup or in the browser, never here.
  if (e.source === "saved_answer" && ackCategories({ label: e.label }).length > 0) return null;
  return allowedFix(e, all);
}

/** Either of the two: what the Server Action and the worker accept. */
export const answerFix = (e: FillReportEntry, all: readonly FillReportEntry[] = [e], prepared = false): InlineFix | null =>
  inlineFix(e, all) ?? changeFix(e, all, prepared);

/** The current answer to start the input with. Empty when the report does not hold it whole and unmasked. */
export function prefillValues(e: FillReportEntry, fix: InlineFix): string[] {
  const value = e.value;
  if (!value || e.source === "eeo" || value.includes("***") || value.endsWith("…")) return [];
  if (fix.input === "select" || fix.input === "checklist") {
    const whole = exactOptionIndex(fix.options, value);
    const parts = whole !== null ? [value] : fix.input === "checklist" ? value.split("; ") : [];
    const picked = parts.map((v) => fix.options[exactOptionIndex(fix.options, v) ?? -1]);
    return picked.every((v): v is string => v !== undefined) ? picked : [];
  }
  if (fix.input === "date") {
    const date = formDate(value);
    return date ? [`${date.slice(6)}-${date.slice(0, 2)}-${date.slice(3, 5)}`] : [];
  }
  return typedValue(fix.input, value) === null ? [] : [value];
}

function allowedFix(e: FillReportEntry, all: readonly FillReportEntry[]): InlineFix | null {
  if (e.source === "eeo" || !KINDS.has(e.kind)) return null;
  const n = normalizeLabel(e.label);
  // A cut label would not match the field again.
  // Nobody can tell what an unnamed field asks, so it is done in the browser.
  if (isUnlabelledField(e.label) || isSignatureBlockLabel(e.label)) return null;
  // Greenhouse's "are you a person" code is typed on the page only (domain/security-code.ts).
  if (isSecurityCodeLabel(e.label)) return null;
  if (n === "" || e.label.endsWith("…") || /captcha|not a robot|verify you are human/.test(n)) return null;
  if (isEeoLabel(e.label) || DEMOGRAPHIC_RE.test(n) || SECRET_RE.test(n)) return null;
  if (isSignatureLabel(e.label) || isSignatureDateLabel(e.label)) return null;
  if (BROWSER_ONLY_RE.test(n)) return null;
  const kind = (e.kind === "url" || e.kind === "email" || e.kind === "tel" || e.kind === "date" ? "text" : e.kind) as AiQuestionKind;
  const reason = aiBlockReason({ label: e.label, kind, ...(e.options ? { options: e.options } : {}) }, FACTS);
  // The candidate's own GPA, address and the like are theirs to type, though never the model's.
  // Whether they can get to an office, and how good or how long they say they are, is theirs to say; only the model may not.
  const own = ((reason === "PERSONAL" || reason === "NOT_ESTABLISHED") && isOwnProfileFact(e.label, e.kind)) || (reason === "NOT_ESTABLISHED" && (isOfficeAttendanceLabel(n) || isOwnStatement(e.label)));
  if (reason !== null && !own && !userMayType(reason, e.kind, n) && !isOneTimeCodeLabel(e.label)) return null;
  if (all.filter((other) => other.label === e.label).length > 1) return null;

  // A button pair: its two answers are known even when the page's texts were not recorded.
  const options = e.options ?? (e.kind === "yesno" ? ["Yes", "No"] : []);
  if (e.kind === "textarea") return { input: "textarea", options: [] };
  if (e.kind === "url" || e.kind === "email" || e.kind === "tel" || e.kind === "date") return { input: e.kind, options: [] };
  if (e.kind === "text") return { input: reason === "PERSONAL" && isLinkLabel(n) ? "url" : "text", options: [] };
  if (options.length === 0) return { input: "text", options: [] };
  return { input: e.kind === "checkboxes" ? "checklist" : "select", options };
}

const linkSchema = z.string().url().regex(/^https:\/\/\S+$/i);
const emailSchema = z.string().email();
const phoneSchema = z.string().max(40).regex(/^[\d\s+()-]+$/).refine((v) => /^\D*(\d\D*){7,15}$/.test(v));

/** A date input's YYYY-MM-DD (or an already converted value) as MM/DD/YYYY, which the form's date boxes take. */
function formDate(value: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const us = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : us ? [us[3], us[1], us[2]] : [];
  if (!y || !m || !d || !z.string().date().safeParse(`${y}-${m}-${d}`).success) return null;
  return `${m}/${d}/${y}`;
}

/** A typed answer in the shape its input asks for, or null. */
function typedValue(input: InlineFix["input"], value: string): string | null {
  if (input === "url") return linkSchema.safeParse(value).success ? value : null;
  if (input === "email") return emailSchema.safeParse(value).success ? value : null;
  if (input === "tel") return phoneSchema.safeParse(value).success ? value : null;
  return input === "date" ? formDate(value) : value;
}

/** The values to fill, or null when the answer does not fit the input. Safe to apply twice. */
export function checkFixValues(fix: InlineFix, values: readonly string[]): string[] | null {
  const clean = values.map((v) => (fix.input === "textarea" ? v : v.replace(/[\r\n\t]+/g, " ")).trim()).filter((v) => v !== "");
  if (clean.length === 0 || clean.length > INLINE_VALUES_MAX || clean.some((v) => v.length > INLINE_TEXT_MAX)) return null;
  if (fix.input !== "checklist" && clean.length !== 1) return null;
  if (fix.input !== "select" && fix.input !== "checklist") {
    const typed = typedValue(fix.input, clean[0] ?? "");
    return typed === null ? null : [typed];
  }
  const picked = clean.map((v) => fix.options[exactOptionIndex(fix.options, v) ?? -1]);
  return picked.every((v): v is string => v !== undefined) ? picked : null;
}

/** Adds the page's option texts to choice entries, open or answered, so the panel can offer them. Nothing else changes. */
export function withFixOptions(entries: readonly FillReportEntry[], fields: readonly RecheckField[]): { entries: FillReportEntry[]; changed: boolean } {
  let changed = false;
  const next = entries.map((e) => {
    if (e.options || e.outcome === "SKIPPED" || e.outcome === "AUTO_ACK") return e;
    const matches = fields.filter((f) => reportLabelKey(f.label) === e.label);
    const options = matches.length === 1 && !matches[0]?.eeo ? matches[0]?.options : undefined;
    // A partial list would hide the right answer, so a long one is left out.
    if (!options || options.length === 0 || options.length > REPORT_MAX_OPTIONS || options.some((o) => o.length > REPORT_OPTION_MAX)) return e;
    if (e.source === "eeo" || isEeoLabel(e.label)) return e;
    changed = true;
    return { ...e, options: [...options] };
  });
  return { entries: next, changed };
}
