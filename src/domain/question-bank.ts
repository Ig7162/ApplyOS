/**
 * What the question bank keeps about a question seen on a run: its wording, kind and option texts. Pure. Never a value,
 * and never EEO, secrets, codes, signatures or a wording that held personal data.
 */
import { isHomeAddressLabel } from "./home-address";
import { isSignatureDateLabel, isSignatureLabel } from "./acknowledgments";
import { DEMOGRAPHIC_RE, SECRET_RE, type FillReportEntry } from "./fill-report";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";
import { hasPersonalData, isOneTimeCodeLabel, isSignatureBlockLabel, isUnlabelledField } from "./label-safety";
import { isLearnableQuestion, learnedKindSchema, type LearnedKind } from "./learned-answers";
import type { QuestionIntent } from "./question-intent";

export const BANK_RETENTION_DAYS = 180;
export const BANK_MAX_PER_USER = 1000;
export const BANK_MAX_OPTIONS = 30;
const MAX_OPTION = 100;

export type BankOutcome = "rule" | "learned" | "ai" | "you" | "unanswered";

export interface BankQuestion {
  label: string;
  labelKey: string;
  kind: string;
  options: string[];
  outcome: BankOutcome;
}

const PII_KINDS: ReadonlySet<string> = new Set(["file", "password", "email", "tel"]);

function outcomeOf(e: FillReportEntry): BankOutcome {
  if (e.fix?.state === "FILLED" || e.fix?.state === "SAVED" || e.source === "you") return "you";
  if (e.outcome === "NEEDS_YOU" || e.outcome === "FAILED" || e.outcome === "SKIPPED") return "unanswered";
  if (e.source === "ai") return "ai";
  return e.source === "past_answer" ? "learned" : "rule";
}

/** `personal` holds the user's name and email: a label quoting either is skipped. */
export function bankQuestion(e: FillReportEntry, personal: readonly string[] = []): BankQuestion | null {
  const label = e.label.replace(/\s+/g, " ").trim();
  const labelKey = normalizeLabel(label);
  if (labelKey.length < 3 || PII_KINDS.has(e.kind) || e.source === "eeo") return null;
  if (isEeoLabel(label) || (DEMOGRAPHIC_RE.test(labelKey) && !/\b(18|eighteen)\b/.test(labelKey)) || SECRET_RE.test(labelKey)) return null;
  if (isOneTimeCodeLabel(label) || isUnlabelledField(label) || isSignatureLabel(label) || isSignatureDateLabel(label) || isSignatureBlockLabel(label)) return null;
  if (hasPersonalData(label) || isHomeAddressLabel(label)) return null;
  const names = personal.flatMap((p) => normalizeLabel(p).split(" ")).filter((w) => w.length >= 3);
  if (names.some((w) => ` ${labelKey} `.includes(` ${w} `))) return null;
  const options = (e.options ?? []).filter((o) => !hasPersonalData(o)).slice(0, BANK_MAX_OPTIONS).map((o) => o.slice(0, MAX_OPTION));
  return { label, labelKey, kind: e.kind, options, outcome: outcomeOf(e) };
}

/** The catalog question an intent asks, when there is one. */
export const INTENT_CATALOG: Partial<Record<QuestionIntent, string>> = {
  RELOCATION: "willingToRelocate", WORK_AUTH: "authorizedToWorkUS", SPONSORSHIP_NOW: "needsSponsorshipNow", SPONSORSHIP_FUTURE: "needsSponsorshipFuture",
  REFERRAL_SOURCE: "referralSource", PRONOUNS: "pronouns", AGE_18: "is18OrOlder", OFFICE_ATTENDANCE: "inOfficeOk", WORKING_MODEL: "inOfficeOk",
  START_DATE: "earliestStartDate", SPOKEN_LANGUAGES: "languages", CODING_LANGUAGE: "preferredCodingLanguage", US_CITIZEN: "usCitizen",
  CITIZENSHIP_COUNTRY: "citizenshipCountries", H1B_HISTORY: "heldH1B", NON_COMPETE: "nonCompete", LINK_GITHUB: "githubUrl",
  LINK_PORTFOLIO: "portfolioUrl", LINK_LINKEDIN: "linkedinUrl", RESIDENCE_STATE: "residenceState",
};

/** The job board and site a question was seen on. */
export function siteOf(jobUrl: string): { ats: string; host: string } {
  const host = URL.canParse(jobUrl) ? new URL(jobUrl).hostname.toLowerCase().replace(/^www\./, "") : "unknown";
  const ats = /greenhouse\.io$/.test(host) ? "greenhouse" : /lever\.co$/.test(host) ? "lever" : /ashbyhq\.com$/.test(host) ? "ashby" : /myworkdayjobs\.com$/.test(host) ? "workday" : "other";
  return { ats, host: host.slice(0, 200) };
}

/** The kind an answer typed on /setup would be saved as; null when this question is only answered on the form. */
export function bankAnswerKind(q: { label: string; kind: string; options: readonly string[] }): LearnedKind | null {
  const kind = learnedKindSchema.safeParse(q.kind);
  // A checkbox group or a choice whose options were never seen cannot be answered from here.
  if (!kind.success || kind.data === "checkboxes") return null;
  if (["select", "radio", "yesno"].includes(kind.data) && q.options.length === 0) return null;
  return isLearnableQuestion({ label: q.label, kind: kind.data, options: q.options }) ? kind.data : null;
}
