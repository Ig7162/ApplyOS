import { z } from "zod";
import { ackCategories } from "./acknowledgments";
import type { FillReportEntry } from "./fill-report";
import { isEeoLabel } from "./form-field-mapping";

/**
 * The gate in front of automatic submission. Pure, and fail closed: anything unknown is a reason not to submit. Reasons
 * and snapshots carry field labels only, never values.
 */

export const DEFAULT_AUTO_SUBMIT_CAP = 10;
export const MAX_AUTO_SUBMIT_CAP = 50;
export const MAX_BLOCKED_COMPANIES = 100;

export interface AutoSubmitSettings {
  enabled: boolean;
  dailyCap: number;
  allowAiEssays: boolean;
  blockedCompanies: string[];
}

export const AUTO_SUBMIT_DEFAULTS: AutoSubmitSettings = { enabled: false, dailyCap: DEFAULT_AUTO_SUBMIT_CAP, allowAiEssays: true, blockedCompanies: [] };

export const autoSubmitSettingsSchema = z.object({
  enabled: z.boolean(),
  dailyCap: z.coerce.number().int().min(1).max(MAX_AUTO_SUBMIT_CAP),
  allowAiEssays: z.boolean(),
  blockedCompanies: z
    .array(z.string())
    .transform((list) => [...new Set(list.map((c) => c.replace(/\s+/g, " ").trim().toLowerCase()).filter(Boolean))])
    .pipe(z.array(z.string().max(200)).max(MAX_BLOCKED_COMPANIES)),
});

/** Shown in the settings and documented in CLAUDE.md. */
export const NEVER_AUTO_SUBMITTED: readonly string[] = [
  "Applications where a required field is empty, failed to fill or was left for you",
  "Choices the AI was not highly confident about, and any answer marked Check this",
  "AI-written essays, if you turn them off",
  "Answers the second AI check did not approve, or could not check",
  "Pages with a CAPTCHA, a sign-in or a validation error",
  "Companies or job boards on your blocked list",
  "Applications you had to help with, or that ApplyOS already pressed Submit on",
  "Forms where the resume upload was not confirmed",
  "An automatically tailored resume with style notes or repaired bullets that you haven't approved",
  "Voluntary self-ID answers you did not consent to",
  "LinkedIn and Indeed",
  "Anything past your daily limit",
];

export interface GateField {
  label: string;
  required: boolean;
  filled: boolean;
}

export interface GatePage {
  captcha: boolean;
  loginWall: boolean;
  validationErrors: boolean;
  /** The form re-read right before submitting; null when it could not be. */
  fields: readonly GateField[] | null;
  /** A dedicated adapter's form always has fields, so an empty re-read means it failed. */
  expectFields: boolean;
}

export interface GateInput {
  settings: AutoSubmitSettings;
  entries: readonly FillReportEntry[];
  page: GatePage;
  company: string;
  /** The job link and where the browser is now. */
  urls: readonly string[];
  submittedToday: number;
  /** This attempt was handed to the user at some point. */
  humanTouched: boolean;
  /** ApplyOS pressed Submit on this application before. */
  alreadyPressed: boolean;
  eeoConsented: boolean;
  /** A replayed prepared application the user is meant to look at. */
  preparedHold?: boolean;
  /** An automatically tailored resume with a style note or a repair, not yet approved by the user. */
  unreadResume?: boolean;
  /** A current proof of the page with everything proven (domain/proof.ts). */
  proven: boolean;
}

export type Verification = { status: "passed" } | { status: "failed"; labels: string[] } | { status: "unavailable" };

export interface GateSnapshot {
  reasons: string[];
  labels: string[];
}

export type GateResult = { ok: true } | { ok: false; reasons: string[] };

const REASON_ALREADY_PRESSED = "ApplyOS already pressed Submit";
const REASON_HELPED = "You helped with this application, so submitting it is yours";
const REASON_PREPARED_HOLD = "This application was prepared for you to check, so submitting it is yours";
const REASON_READ_RESUME = "Read the tailored resume first";
const REASON_UNREADABLE = "Couldn't re-read the form";
const REASON_UNCHECKED = "Couldn't double-check the answers";

export const REASON_NOT_PROVEN = "The filled form couldn't be double-checked";

/**
 * Is every reason something only the user can deal with (a missing answer, an unsure one, a CAPTCHA, a limit)? Then an
 * absent user's form can be parked at once. False for our own trouble reading or checking, and after an earlier press.
 */
export function onlyTheUserCanFix(reasons: readonly string[]): boolean {
  const not = [REASON_ALREADY_PRESSED, REASON_HELPED, REASON_PREPARED_HOLD, REASON_UNREADABLE, REASON_UNCHECKED, REASON_NOT_PROVEN, "Automatic submission is off", "LinkedIn and Indeed"];
  return reasons.length > 0 && !reasons.some((r) => not.some((n) => r.startsWith(n)));
}

const FORBIDDEN_HOSTS = ["linkedin.com", "indeed.com"];
const GENERIC_HOST_PARTS = new Set(["www", "com", "co", "io", "org", "net", "eu", "careers", "jobs", "boards", "job-boards", "apply", "greenhouse", "lever", "ashbyhq"]);
const FILLED: ReadonlySet<FillReportEntry["outcome"]> = new Set(["FILLED", "AI_FILLED", "AI_DRAFT", "AUTO_ACK"]);

const parse = (url: string): URL | null => (URL.canParse(url) ? new URL(url) : null);

const companyKey = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(inc|llc|ltd|corp|corporation)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Every name a blocked entry may match: the company, the job board slug and the host's own labels. */
function siteKeys(urls: readonly string[]): Set<string> {
  const keys = new Set<string>();
  for (const raw of urls) {
    const u = parse(raw);
    if (!u) continue;
    const host = u.hostname.toLowerCase();
    keys.add(host);
    for (const part of host.split(".")) if (!GENERIC_HOST_PARTS.has(part) && !/^wd\d+$/.test(part)) keys.add(part);
    const first = u.pathname.split("/").filter(Boolean)[0];
    const slug = first === "embed" ? u.searchParams.get("for") : /(greenhouse\.io|lever\.co|ashbyhq\.com)$/.test(host) ? first : null;
    if (slug) keys.add(slug.toLowerCase());
  }
  return keys;
}

/** Generous on purpose: a false match only means the user submits that one. */
export function isBlockedCompany(blocked: readonly string[], company: string, urls: readonly string[]): boolean {
  const name = ` ${companyKey(company)} `;
  const sites = siteKeys(urls);
  return blocked.some((entry) => {
    const raw = entry.toLowerCase().trim();
    const key = companyKey(entry);
    if (!key) return false;
    return name.includes(` ${key} `) || sites.has(raw) || sites.has(key.replace(/ /g, "")) || sites.has(key.replace(/ /g, "-"));
  });
}

const isForbiddenSite = (url: string): boolean => {
  const host = parse(url)?.hostname.toLowerCase();
  return host !== undefined && FORBIDDEN_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
};

const names = (labels: Iterable<string>): string => {
  const list = [...new Set([...labels].map((l) => l.replace(/\s+/g, " ").trim().slice(0, 80)))];
  return `${list.slice(0, 5).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}`;
};

/**
 * What is wrong with the form itself. Also the whole check behind the user's own "Submit" tap (SUBMIT_NOW): the rest of
 * the gate is about pressing with nobody watching.
 */
export function formReasons(entries: readonly FillReportEntry[], page: GatePage): string[] {
  const reasons: string[] = [];
  if (page.captcha) reasons.push("The page shows a CAPTCHA");
  if (page.loginWall) reasons.push("The page asks for a sign-in");
  if (page.validationErrors) reasons.push("The form shows a validation error");
  if (page.fields === null || (page.expectFields && page.fields.length === 0)) reasons.push(REASON_UNREADABLE);

  const unfilled = [
    ...entries.filter((e) => e.required && !FILLED.has(e.outcome)).map((e) => e.label),
    ...(page.fields ?? []).filter((f) => f.required && !f.filled).map((f) => f.label),
  ];
  if (unfilled.length > 0) reasons.push(`Required fields weren't filled: ${names(unfilled)}`);
  return reasons;
}

export const isForbiddenSubmitSite = (urls: readonly string[]): boolean => urls.some(isForbiddenSite);

/** Everything that can be decided without the second AI check. Empty = the check is worth running. */
export function gateReasons(input: GateInput): string[] {
  const { settings, entries, page } = input;
  if (!settings.enabled) return ["Automatic submission is off"];
  const reasons: string[] = [];
  if (input.alreadyPressed) reasons.push(`${REASON_ALREADY_PRESSED} on this application once. Check your email before submitting again`);
  if (input.humanTouched) reasons.push(REASON_HELPED);
  if (input.preparedHold) reasons.push(REASON_PREPARED_HOLD);
  // The user's to clear, so it is not in onlyTheUserCanFix's list: the form can be parked.
  if (input.unreadResume) reasons.push(REASON_READ_RESUME);
  if (!input.proven) reasons.push(REASON_NOT_PROVEN);
  if (input.urls.some(isForbiddenSite)) reasons.push("LinkedIn and Indeed are never submitted automatically");
  if (isBlockedCompany(settings.blockedCompanies, input.company, input.urls)) reasons.push("This company is on your blocked list");
  if (input.submittedToday >= settings.dailyCap) reasons.push(`Today's limit of ${settings.dailyCap} automatic submissions is reached`);
  reasons.push(...formReasons(entries, page));

  const toCheck = entries.filter((e) => e.flag === "check").map((e) => e.label);
  if (toCheck.length > 0) reasons.push(`Check these: ${names(toCheck)}`);
  const unsure = entries.filter((e) => e.outcome === "AI_FILLED" && e.confidence !== "high" && e.flag !== "check").map((e) => e.label);
  if (unsure.length > 0) reasons.push(`The AI wasn't sure about: ${names(unsure)}`);
  // Answers reached by classifying a new wording, or by matching an option worded differently, wait for a human look.
  const inferred = entries.filter((e) => FILLED.has(e.outcome) && (e.intent === true || e.matched === "equivalence")).map((e) => e.label);
  if (inferred.length > 0) reasons.push(`Answered from a new wording, check these: ${names(inferred)}`);
  // Agreements that bind are pressed by the user: a typed signature, an arbitration waiver, or a truth certification over AI-written answers.
  const agreed = new Set(entries.filter((e) => FILLED.has(e.outcome)).flatMap((e) => ackCategories({ label: e.label })));
  if (agreed.has("ESIGNATURE") || entries.some((e) => e.signed)) reasons.push("Your typed signature is on this form, so submitting it is yours");
  if (agreed.has("ARBITRATION")) reasons.push("This form accepts an arbitration agreement, so submitting it is yours");
  if (agreed.has("ACCURACY_CERTIFICATION") && entries.some((e) => e.outcome === "AI_FILLED" || e.outcome === "AI_DRAFT")) {
    reasons.push("It certifies the answers are true and AI wrote some, so submitting it is yours");
  }
  const drafts = entries.filter((e) => e.outcome === "AI_DRAFT").map((e) => e.label);
  if (!settings.allowAiEssays && drafts.length > 0) reasons.push(`AI-written answers need your review: ${names(drafts)}`);

  // An agreement ticked by the user's own opt-in is not a self-ID answer, whatever words it uses.
  const selfId = entries.filter(
    (e) => (e.source === "eeo" || isEeoLabel(e.label)) && !(e.outcome === "AUTO_ACK" && e.source === "saved_answer") && FILLED.has(e.outcome) && (!input.eeoConsented || e.outcome !== "FILLED"),
  );
  if (selfId.length > 0) reasons.push(`Self-ID answers you haven't consented to: ${names(selfId.map((e) => e.label))}`);

  if (!entries.some((e) => e.kind === "file" && e.outcome === "FILLED" && e.source === "profile")) reasons.push("The resume upload wasn't confirmed");
  return reasons;
}

export function evaluateAutoSubmit(input: GateInput, verification: Verification): GateResult {
  const reasons = gateReasons(input);
  if (verification.status === "unavailable") reasons.push(REASON_UNCHECKED);
  if (verification.status === "failed") {
    reasons.push(verification.labels.length > 0 ? `The double-check flagged: ${names(verification.labels)}` : "The double-check found a problem");
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
