/**
 * The answer receipt: one short line saying where an answer on a form came from. Pure. The line is built from our own
 * words; the few values in it (`closest`, `site`) were sanitized by reportEntry. Never log lines: they can hold values.
 */
import { helpQuestion, isTitleLabel } from "./field-help";
import { ACK_DESCRIPTIONS, ackCategories } from "./acknowledgments";
import { ASK_NOTE, BLANK_NOTE, type CorrectionReason } from "./corrections";
import type { AnswerFrom, FillReportEntry } from "./fill-report";
import {
  chooseComboboxOption,
  normalizeLabel,
  normalizeOptionText,
  ruleNameFor,
  type MappingResult,
} from "./form-field-mapping";
import { compatible } from "./learned-answers";
import { finalQuestion } from "./preamble";
import { findRegion } from "./regions";
import { catalogEntry, catalogIdFor } from "./setup-catalog";

/** What each rule reads, in words. */
const RULE_WORDS: Readonly<Record<string, string>> = {
  graduationDate: "Graduation date", highSchoolMinimum: "Education", meetsEducation: "Education", cityCountry: "Location",
  experienceYears: "Job dates", highestEducation: "Education", employeeReferral: "Referral source", compliance: "Application answers",
  offerDeadline: "Offer deadline", rankedPreference: "Ranked preferences", ageEighteen: "18 or older", ageUnderEighteen: "18 or older",
  gpa: "GPA", codingLanguage: "Preferred coding language", residentOf: "State you live in", generalDynamics: "Job history",
  currentOrFormerEmployee: "Job history", currentEmployee: "Job history", previouslyEmployed: "Previously employed", inOffice: "Office attendance",
  providingServices: "Job history", firstAndLastName: "Name", firstName: "First name", lastName: "Last name", fullName: "Name", email: "Email",
  phoneType: "Phone type", phone: "Phone", linkedin: "LinkedIn", githubOrPortfolio: "GitHub or portfolio", github: "GitHub",
  portfolio: "Portfolio", website: "Website", currentCompany: "Current company", currentTitle: "Current title", city: "City",
  location: "Location", region: "State", country: "Country", postalCode: "ZIP code", addressLine1: "Street address",
  addressLine2: "Address line 2", county: "County", pronouns: "Pronouns", residenceState: "State you live in",
  sponsorshipFuture: "Visa sponsorship", sponsorship: "Visa sponsorship", workAuthorization: "Work authorization",
  graduatedYet: "Education dates", haveOrExpectDegree: "Degree", countryToWorkIn: "Work authorization", movingSentence: "Willing to relocate",
  relocation: "Willing to relocate", workModel: "Work arrangement", educationDate: "Education dates", startDate: "Earliest start date",
  salary: "Salary expectation", source: "Referral source", school: "School", degree: "Degree", discipline: "Major",
  spokenLanguages: "Spoken languages",
};

/** Rules whose answer is one of the user's saved application answers or preferences, not the resume. */
const SAVED_RULES: ReadonlySet<string> = new Set([
  "compliance", "offerDeadline", "rankedPreference", "ageEighteen", "ageUnderEighteen", "codingLanguage", "residentOf", "inOffice",
  "previouslyEmployed", "pronouns", "residenceState", "sponsorshipFuture", "sponsorship", "workAuthorization", "relocation",
  "workModel", "movingSentence", "countryToWorkIn", "startDate", "salary", "source", "spokenLanguages", "employeeReferral",
]);

const ENTRY_RE = /\((work experience|education|experience) \d+\)\s*\*?\s*$/i;

type Traced = Pick<FillReportEntry, "label" | "kind" | "required" | "outcome" | "source" | "from" | "wording" | "help">;

const fieldOf = (label: string, e: Traced) => ({ label, kind: e.kind, required: e.required });

/**
 * What can be told about a rule-made answer from its question alone: the rule, the /setup question it matched, and the
 * single question a long wording was read as. Recorded at fill time; also used for reports written before that.
 */
export function traceRule(e: Traced): Pick<AnswerFrom, "rule" | "ask" | "readAs"> {
  if (e.source !== "profile" && e.source !== "saved_answer") return {};
  if (ENTRY_RE.test(e.label)) return {};
  let label = e.from?.readAs ?? e.wording ?? e.label;
  let readAs = e.from?.readAs;
  // A heading whose question stands in its description was read as that question.
  const described = !readAs && e.help && isTitleLabel(label) ? helpQuestion(e.help) : null;
  if (described && (ruleNameFor(fieldOf(described, e)) || catalogIdFor(fieldOf(described, e)))) {
    label = described;
    readAs = described;
  }
  let rule = ruleNameFor(fieldOf(label, e));
  let id = catalogIdFor(fieldOf(label, e));
  if (!rule && !id) {
    const question = finalQuestion(label);
    if (question) {
      rule = ruleNameFor(fieldOf(question, e));
      id = catalogIdFor(fieldOf(question, e));
      if (rule || id) {
        label = question;
        readAs = question;
      }
    }
  }
  const ask = id ? catalogEntry(id)?.question : undefined;
  return { ...(rule ? { rule } : {}), ...(ask ? { ask: ask.slice(0, 200) } : {}), ...(readAs ? { readAs: readAs.slice(0, 200) } : {}) };
}

const day = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};

type Attached = NonNullable<AnswerFrom["file"]>;

/** Which resume it is, going by the file that went up. */
export const resumeLine = (f: Attached): string => (f.tailored ? (f.company ? `Tailored for ${f.company}` : "Tailored for this job") : "Your original");

function fileLine(e: Traced & { value?: string | undefined }): string {
  if (e.from?.file) return resumeLine(e.from.file);
  if (/cover[ _-]?letter/i.test(`${e.label} ${e.value ?? ""}`)) return "Your cover letter";
  return "Your resume. ApplyOS didn't record which version.";
}

/** Records which stored file an upload was: only when the entry names the very file the run holds. */
export function withAttachedFile(entry: FillReportEntry, file: { name: string; resume?: { key: string; tailored: boolean } | undefined } | null, company: string): FillReportEntry {
  if (entry.kind !== "file" || entry.outcome !== "FILLED" || entry.source !== "profile" || !file?.resume || entry.value !== file.name) return entry;
  return { ...entry, from: { ...entry.from, file: { ...file.resume, ...(company ? { company: company.slice(0, 200) } : {}) } } };
}

/** What the form holds as the resume. `file` null = one went up before ApplyOS kept track of which. Null = none went up. */
export function attachedResume(entries: readonly FillReportEntry[]): { entry: FillReportEntry; file: Attached | null } | null {
  const uploads = entries.filter((e) => e.kind === "file" && e.outcome === "FILLED" && !/cover[ _-]?letter/i.test(`${e.label} ${e.value ?? ""}`));
  const known = uploads.filter((e) => e.from?.file).at(-1);
  if (known) return { entry: known, file: known.from!.file! };
  const some = uploads.find((e) => /\b(resume|cv|curriculum vitae)\b/i.test(`${e.label} ${(e.value ?? "").replace(/[_.]/g, " ")}`));
  return some ? { entry: some, file: null } : null;
}

function ruleLine(e: Traced & { value?: string | undefined }): string {
  const from = { ...traceRule(e), ...e.from };
  if (ENTRY_RE.test(e.label)) return "Your profile: work and education history";
  if (from.rule === "experienceYears") return "Worked out from your job dates";
  const words = from.rule ? RULE_WORDS[from.rule] : undefined;
  // A question only /setup knows, or a rule that reads a saved answer: name the question it matched.
  if (from.ask && (!words || (from.rule && SAVED_RULES.has(from.rule)) || e.source === "saved_answer")) return `Your saved answer: ${from.ask}`;
  if (e.kind === "file") return fileLine(e);
  const saved = from.rule ? SAVED_RULES.has(from.rule) : e.source === "saved_answer";
  const head = saved ? "Your saved answer" : "Your profile";
  return words ? `${head}: ${words}` : head;
}

/** The one line under an answer. Empty for a field nothing was written to. */
export function sourceLine(e: Traced & { signed?: true | undefined; value?: string | undefined }): string {
  if (e.outcome === "NEEDS_YOU" || e.outcome === "FAILED" || e.outcome === "SKIPPED") return "";
  if (e.outcome === "AUTO_ACK") {
    const names = e.signed ? [ACK_DESCRIPTIONS.ESIGNATURE] : ackCategories({ label: e.wording ?? e.label }).map((c) => ACK_DESCRIPTIONS[c]);
    return names.length > 0 ? `You agreed (permission: ${names.join(", ")})` : "You agreed (permission)";
  }
  if (e.from?.corrected) return "Your correction";
  if (e.outcome === "AI_DRAFT" || e.outcome === "AI_FILLED" || e.source === "ai") return e.outcome === "AI_DRAFT" ? "Written by AI" : "Chosen by AI";
  if (e.source === "eeo") return "Your voluntary self-ID answers, not shown here";
  if (e.source === "page") return e.from?.site ? `The site had ${e.from.site.had}, your profile says ${e.from.site.mine}` : "Already on the page (the site filled it)";
  if (e.from?.earlier) return "Already on the page (you typed it earlier)";
  if (e.from?.again) return "Filled by ApplyOS last time";
  if (e.source === "you") return "You typed this";
  if (e.source === "past_answer") {
    const t = e.from?.typed;
    return t ? `You typed this${t.company ? ` on ${t.company}` : ""}, ${day(t.on)}` : "You typed this on an earlier application";
  }
  const line = e.from?.closest ? `Closest match to your saved answer “${e.from.closest}”` : ruleLine(e);
  const readAs = e.from?.readAs ?? traceRule(e).readAs;
  return readAs ? `${line} · Read as: ${readAs}` : line;
}

/** Answers worth a look before submitting: written or chosen by AI, a guessed wording, a closest match, or a difference. */
export function needsCheck(e: Pick<FillReportEntry, "outcome" | "flag" | "intent" | "matched" | "from">): boolean {
  if (e.outcome === "NEEDS_YOU" || e.outcome === "FAILED" || e.outcome === "SKIPPED" || e.outcome === "AUTO_ACK") return false;
  if (e.from?.corrected) return false;
  return e.outcome === "AI_DRAFT" || e.outcome === "AI_FILLED" || e.flag === "check" || e.intent === true || e.matched !== undefined || e.from?.site !== undefined;
}

// ---------- what the page already held ----------

const fold = (v: string): string => normalizeOptionText(v).replace(/ /g, "");
const bare = (v: string): string => v.toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "");

function same(kind: string, page: string, mine: string, label: string): boolean {
  const a = fold(page);
  const b = fold(mine);
  if (a === "" || b === "" || a === b) return true;
  if (kind === "tel" || /\b(phone|mobile|telephone)\b/.test(normalizeLabel(label))) {
    const x = page.replace(/\D/g, "").slice(-10);
    const y = mine.replace(/\D/g, "").slice(-10);
    return x === "" || y === "" || x === y;
  }
  if (kind === "url" || /^https?:/i.test(page) || /^https?:/i.test(mine)) return bare(page) === bare(mine);
  const region = (v: string) => findRegion(v)?.name;
  if (region(page) !== undefined && region(page) === region(mine)) return true;
  // "United States +1", "Wilmington, North Carolina", "Bachelor's Degree (BS)": one spelled out further.
  const words = (v: string) => ` ${normalizeOptionText(v)} `;
  if (words(page).includes(words(mine)) || words(mine).includes(words(page))) return true;
  return chooseComboboxOption([page], mine) !== null;
}

/**
 * The page already held `page`: what the rules would have written when that is something else, else null. Only plain
 * single answers are compared; anything unsure counts as the same, so nothing is flagged by guesswork.
 */
export function differsFromRule(f: { label: string; kind: string }, page: string | readonly string[] | undefined, result: MappingResult): string | null {
  if (result.kind !== "VALUE" || result.ack || result.pick || result.choose || result.school) return null;
  if (typeof result.value !== "string" || !["text", "email", "tel", "url", "select", "radio", "combobox", "yesno"].includes(f.kind)) return null;
  const had = (typeof page === "string" ? [page] : [...(page ?? [])]).map((v) => v.trim()).filter(Boolean);
  const [only] = had;
  if (had.length !== 1 || only === undefined) return null;
  if ([result.value, ...(result.alt ?? []), ...(result.hints ?? [])].some((mine) => same(f.kind, only, mine, f.label))) return null;
  return result.value;
}

/** What the run knows about one reported answer beyond what the filler said. */
export interface ReceiptContext {
  /** The correction that spoke for this question. */
  corrected?: "answer" | "ask" | "blank" | undefined;
  /** It was typed back from this application's saved answers, and the user had typed it there themselves. */
  replayed?: boolean | undefined;
  /** The past answers, for where and when one was typed. Newest first. */
  past: ReadonlyArray<{ labelKey: string; kind: string; updatedAt?: Date | undefined; company?: string | null | undefined }>;
}

const WRITTEN: ReadonlySet<string> = new Set(["FILLED", "AI_FILLED", "AI_DRAFT"]);

/** Records at fill time where the answer came from, so the receipt says the same thing later. */
export function withReceipt(entry: FillReportEntry, ctx: ReceiptContext): FillReportEntry {
  const written = WRITTEN.has(entry.outcome);
  const from: AnswerFrom = { ...traceRule(entry), ...entry.from };
  if (ctx.corrected === "answer" && written) from.corrected = true;
  if (ctx.replayed && written) from.earlier = true;
  else if (entry.source === "past_answer" && ctx.corrected !== "answer") {
    const key = normalizeLabel(entry.label);
    const hit = ctx.past.find((a) => a.labelKey === key && compatible(a.kind, entry.kind));
    if (hit?.updatedAt) from.typed = { ...(hit.company ? { company: hit.company.slice(0, 200) } : {}), on: hit.updatedAt.toISOString().slice(0, 10) };
  }
  const note = !written && ctx.corrected === "ask" ? ASK_NOTE : !written && ctx.corrected === "blank" ? BLANK_NOTE : entry.note;
  return { ...entry, ...(Object.keys(from).length > 0 ? { from } : {}), ...(note ? { note } : {}) };
}

/** Which route answered: a code for corrections, logs and the digest. Never a value. */
export function routeOf(e: Traced & Pick<FillReportEntry, "intent" | "matched">): string {
  if (e.from?.corrected) return "correction";
  if (e.outcome === "AI_DRAFT" || e.outcome === "AI_FILLED" || e.source === "ai") return "ai";
  if (e.matched !== undefined || e.from?.closest) return "equivalence";
  if (e.intent) return "intent";
  if (e.from?.earlier || e.from?.again) return "replay";
  if (e.source === "past_answer") return "learned";
  if (e.source === "page" || e.source === "you" || e.source === "eeo" || e.source === "none") return e.source;
  const from = { ...traceRule(e), ...e.from };
  if (from.readAs) return "preamble";
  return from.rule ? `rule:${from.rule}` : "rule";
}

/** What was probably wrong, going by where the answer came from. The user can pick another. */
export function defaultReason(e: Traced & Pick<FillReportEntry, "intent" | "matched">): CorrectionReason {
  const route = routeOf(e);
  if (route === "ai") return "UNTRUE";
  if (route === "equivalence") return "WRONG_CHOICE";
  if (route === "intent" || route === "preamble" || route === "page" || route === "correction") return "MISREAD";
  return "OUT_OF_DATE";
}
