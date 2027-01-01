/**
 * The "never ask me again" questions on /setup. Pure. Each one is answered by a rule in form-field-mapping.ts (the
 * catalog test maps every example wording), and says where it is stored: an existing profile field wherever one exists,
 * so nothing is asked twice. Never an ID number, birth date, health, criminal or salary history, password or reference.
 */
import {
  CLEARANCE_LEVELS,
  EDUCATION_LEVELS,
  TRAVEL_PERCENTS,
  type ApplicationPreferences,
  type CommonAnswers,
  type ResumeData,
  type SetupFacts,
  type SetupPrivate,
} from "@/db/types";
import { classifyComplianceQuestion, AI_USAGE_LEVELS } from "./compliance-answers";
import { COUNTRIES } from "./countries";
import { ruleNameFor } from "./form-field-mapping";
import { industryName, monthName, monthOf } from "./named-questions";
import { findRegion } from "./regions";
import { findTerm } from "./resume-terms";
import { classifyRanked } from "./saved-answers";
import { classifyScreeningQuestion } from "./saved-screening";
import { isTextingQuestion } from "./texting";
import { asksNamedYears, classifySetupQuestion, setupText } from "./setup-questions";

export type SetupInputType = "yesno" | "onlyYes" | "choice" | "multi" | "list" | "text" | "url" | "date" | "number" | "deadline" | "technologies" | "ratings" | "industries" | "startMonths";
export type SetupStore = "common" | "preferences" | "facts" | "private";

export interface CatalogEntry {
  /** Also the key in its store (salaryMin is preferences.salaryExpectation). */
  id: string;
  store: SetupStore;
  question: string;
  help?: string;
  input: SetupInputType;
  options?: ReadonlyArray<{ value: string; label: string }>;
  /** A form wording this answers (and the options such a form offers). The test proves each one. */
  example: { label: string; kind: "text" | "radio" | "select" | "url"; options?: string[] };
}

export interface SetupGroup {
  id: string;
  title: string;
  /** Rarely asked: listed under "More". */
  more: boolean;
  entries: CatalogEntry[];
}

const YN = ["Yes", "No"];
const opts = (values: readonly (string | number)[], label: (v: string) => string = (v) => v) => values.map((v) => ({ value: String(v), label: label(String(v)) }));
const yesno = (id: string, store: SetupStore, question: string, wording: string, help?: string): CatalogEntry => ({
  id, store, question, input: "yesno", example: { label: wording, kind: "radio", options: YN }, ...(help ? { help } : {}),
});

const EDUCATION_NAMES: Record<string, string> = { high_school: "High school", associate: "Associate's", bachelor: "Bachelor's", master: "Master's", doctorate: "Doctorate" };
const CLEARANCE_NAMES: Record<string, string> = { none: "None", public_trust: "Public Trust", secret: "Secret", top_secret: "Top Secret", ts_sci: "TS/SCI" };
const AI_NAMES: Record<string, string> = { none: "I don't use them", occasionally: "Now and then", regularly: "Regularly", daily: "Every day", builds: "I build with them" };

/** In order of how often forms ask. */
export const SETUP_GROUPS: readonly SetupGroup[] = [
  {
    id: "eligibility", title: "Work eligibility", more: false, entries: [
      yesno("authorizedToWorkUS", "common", "Are you legally allowed to work in the United States?", "Are you legally authorized to work in the United States?"),
      yesno("needsSponsorshipNow", "common", "Do you need visa sponsorship now?", "Do you require visa sponsorship?"),
      yesno("needsSponsorshipFuture", "common", "Will you need visa sponsorship in the future?", "Will you require sponsorship in the future?"),
      yesno("is18OrOlder", "common", "Are you 18 or older?", "Are you at least 18 years of age?"),
    ],
  },
  {
    id: "where-when", title: "Where and when", more: false, entries: [
      yesno("willingToRelocate", "preferences", "Are you willing to relocate?", "Are you willing to relocate?"),
      {
        id: "inOfficeOk", store: "common", question: "Which work setups will you accept?", input: "choice",
        options: [{ value: "remote_only", label: "Remote only" }, { value: "hybrid_ok", label: "Hybrid is fine" }, { value: "onsite_ok", label: "Fully on-site is fine" }],
        example: { label: "Are you able to work from our office in a hybrid arrangement?", kind: "radio", options: YN },
      },
      { id: "earliestStartDate", store: "preferences", question: "What is the earliest date you can start?", help: "Once it has passed, forms get the next work day.", input: "date", example: { label: "What is your earliest start date?", kind: "text" } },
      { id: "residenceState", store: "common", question: "Which state or province do you live in?", input: "text", example: { label: "What state do you reside in?", kind: "text" } },
    ],
  },
  {
    id: "where-you-live", title: "Where you live", more: false, entries: [
      { id: "addressLine1", store: "private", question: "What is your street address?", help: "Stored encrypted. Only typed into address boxes, never sent to AI.", input: "text", example: { label: "Address", kind: "text" } },
      { id: "addressLine2", store: "private", question: "Apartment, suite or unit?", help: "Leave unset if you have none.", input: "text", example: { label: "Address Line 2", kind: "text" } },
      { id: "county", store: "private", question: "Which county do you live in?", input: "text", example: { label: "County", kind: "text" } },
    ],
  },
  {
    id: "applications", title: "About your applications", more: false, entries: [
      { id: "referralSource", store: "common", question: "Where do you usually hear about jobs?", help: "For example LinkedIn, Job board or Company website.", input: "text", example: { label: "How did you hear about us?", kind: "text" } },
      { id: "referralSecondChoice", store: "facts", question: "If that isn't on the list, what should ApplyOS pick?", help: "For example Company website. Leave unset to choose yourself.", input: "text", example: { label: "How did you hear about us?", kind: "text" } },
      yesno("previouslyEmployedAtEmployer", "common", "Have you worked before at companies you are applying to?", "Have you previously been employed here?", "Leave unset if it differs by company."),
      { id: "noOutsideApplications", store: "common", question: "Do you apply to jobs only through ApplyOS?", help: "Lets ApplyOS answer \"have you applied here before?\" with No when its own history shows none.", input: "onlyYes", example: { label: "Have you previously applied to Initech?", kind: "radio", options: YN } },
    ],
  },
  {
    id: "texts", title: "Text messages", more: false, entries: [
      { ...yesno("textsOk", "facts", "May employers text you about your application?", "We may use SMS during the hiring process. Do you give us permission to text you?"), help: "No answers every such question. Yes only answers ones limited to recruiting texts: calls, automated messages or marketing stay yours." },
    ],
  },
  {
    id: "address", title: "How to address you", more: false, entries: [
      { id: "preferredName", store: "facts", question: "What name do you like to be called?", input: "text", example: { label: "Preferred name", kind: "text" } },
      { id: "pronouns", store: "common", question: "What are your pronouns?", input: "text", example: { label: "Pronouns", kind: "text" } },
      { id: "languages", store: "common", question: "Which languages do you speak?", help: "Separate with commas. Put your strongest first.", input: "list", example: { label: "Which languages do you speak?", kind: "text" } },
    ],
  },
  {
    id: "school-skills", title: "School and skills", more: false, entries: [
      { id: "highestCompletedEducation", store: "facts", question: "What is the highest level of school you have finished?", input: "choice", options: opts(EDUCATION_LEVELS, (v) => EDUCATION_NAMES[v] ?? v), example: { label: "Do you have a bachelor's degree?", kind: "radio", options: YN } },
      yesno("currentlyEnrolled", "facts", "Are you a student right now?", "Are you currently enrolled in a degree program?"),
      { id: "preferredCodingLanguage", store: "common", question: "Which programming language do you prefer?", input: "text", example: { label: "Preferred programming language", kind: "text" } },
      { id: "technologies", store: "facts", question: "How many years have you used each technology at work or in an internship?", help: "One per line, like \"React: 2\". Use 0 for none and 0.5 for under a year.", input: "technologies", example: { label: "How many years of experience do you have with React?", kind: "text" } },
    ],
  },
  {
    id: "experience", title: "Your experience", more: false, entries: [
      yesno("ledProject", "facts", "Have you ever led a project?", "Have you led a project?", "At work, at school or on your own."),
      { id: "ratings", store: "facts", question: "How do you rate your own skills, from 1 to 5?", help: "One per line, like \"Python: 4\". 5 is the highest. Only used where a form asks on a scale of 1 to 5.", input: "ratings", example: { label: "How would you rate your Python skills on a scale of 1 to 5?", kind: "select", options: ["1", "2", "3", "4", "5"] } },
      { id: "industries", store: "facts", question: "Which industries do you have experience in?", help: "One per line, yes or no, like \"Healthcare: no\".", input: "industries", example: { label: "Do you have experience in the healthcare industry?", kind: "radio", options: YN } },
      { id: "startMonths", store: "facts", question: "Could you start in these months?", help: "One per line, like \"September 2027 full time: yes\". Your questions add the months that forms ask about.", input: "startMonths", example: { label: "Will you be available to begin full-time employment in September 2027?", kind: "radio", options: YN } },
    ],
  },
  {
    id: "current-job", title: "Your current job and pay", more: false, entries: [
      { id: "salaryMin", store: "preferences", question: "What yearly pay do you want to ask for?", help: "A number, in your profile's currency (USD if unset).", input: "number", example: { label: "Desired salary", kind: "text" } },
      yesno("currentlyEmployed", "facts", "Are you employed right now?", "Are you currently employed?"),
      { id: "noticePeriodDays", store: "preferences", question: "How much notice do you need to give, in days?", help: "0 if you can start right away.", input: "number", example: { label: "What is your notice period?", kind: "text" } },
      yesno("contactCurrentEmployer", "facts", "May employers contact your current employer?", "May we contact your current employer?"),
    ],
  },
  {
    id: "links", title: "Your links", more: false, entries: [
      { id: "linkedinUrl", store: "facts", question: "What is your LinkedIn address?", input: "url", example: { label: "LinkedIn Profile", kind: "url" } },
      { id: "githubUrl", store: "facts", question: "What is your GitHub address?", input: "url", example: { label: "GitHub URL", kind: "url" } },
      { id: "portfolioUrl", store: "facts", question: "Do you have a portfolio or website?", input: "url", example: { label: "Portfolio URL", kind: "url" } },
    ],
  },
  {
    id: "travel", title: "Schedule and travel", more: true, entries: [
      { id: "travelPercent", store: "facts", question: "How much of the time can you travel for work?", input: "choice", options: opts(TRAVEL_PERCENTS, (v) => `${v}%`), example: { label: "Are you willing to travel up to 25% of the time?", kind: "radio", options: YN } },
      yesno("weekends", "facts", "Can you work weekends?", "Are you able to work weekends?"),
      yesno("nightShifts", "facts", "Can you work evenings or night shifts?", "Are you willing to work night shifts?"),
      yesno("overtime", "facts", "Can you work overtime?", "Are you willing to work overtime as needed?"),
    ],
  },
  {
    id: "on-call", title: "On call and getting there", more: true, entries: [
      yesno("onCall", "facts", "Will you join an on-call rotation?", "Are you willing to participate in an on-call rotation?"),
      yesno("driversLicense", "facts", "Do you have a valid driver's license?", "Do you have a valid driver's license?"),
      yesno("reliableTransport", "facts", "Do you have reliable transportation to work?", "Do you have reliable transportation?"),
      yesno("reliableInternet", "facts", "Do you have reliable internet at home?", "Do you have a reliable internet connection?"),
    ],
  },
  {
    id: "work-type", title: "Kinds of work", more: true, entries: [
      { id: "remotePreference", store: "preferences", question: "Which work setup do you like best?", input: "choice", options: [{ value: "REMOTE", label: "Remote" }, { value: "HYBRID", label: "Hybrid" }, { value: "ONSITE", label: "On-site" }, { value: "ANY", label: "No preference" }], example: { label: "What is your preferred work arrangement?", kind: "radio", options: ["Remote", "Hybrid", "On-site"] } },
      yesno("openToContract", "facts", "Would you take a contract role?", "Are you open to a contract position?"),
      yesno("openToPartTime", "facts", "Would you take a part-time role?", "Are you open to a part-time position?"),
      yesno("openToInternship", "facts", "Would you take an internship?", "Are you open to an internship?"),
    ],
  },
  {
    id: "offices", title: "Offices and offers", more: true, entries: [
      yesno("needsRelocationAssistance", "facts", "Would you need help paying for a move?", "Will you require relocation assistance?"),
      { id: "locationPreferences", store: "common", question: "Which office cities do you prefer?", help: "Up to 5, best first, separated by commas.", input: "list", example: { label: "Preferred office location", kind: "select", options: ["Raleigh", "Austin"] } },
      { id: "engineeringInterests", store: "common", question: "Which kinds of engineering interest you?", help: "Up to 6, best first, for example Backend, Full-stack.", input: "list", example: { label: "First choice engineering interest", kind: "select", options: ["Backend", "Frontend"] } },
      { id: "offerDeadline", store: "common", question: "Do you have a deadline on another offer?", input: "deadline", example: { label: "Do you have any offer deadlines?", kind: "radio", options: YN } },
    ],
  },
  {
    id: "citizenship", title: "Citizenship and clearance", more: true, entries: [
      yesno("usCitizen", "common", "Are you a U.S. citizen?", "Are you a U.S. citizen?", "Yes also answers \"Are you a U.S. person?\" when its definition includes U.S. citizens. With No, you answer those yourself."),
      { id: "citizenshipCountries", store: "common", question: "Which countries are you a citizen of?", help: "Up to 3.", input: "multi", options: opts(COUNTRIES), example: { label: "Country of citizenship", kind: "text" } },
      { id: "clearanceLevel", store: "private", question: "Which security clearance do you hold now?", help: "Stored encrypted. Never sent to AI.", input: "choice", options: opts(CLEARANCE_LEVELS, (v) => CLEARANCE_NAMES[v] ?? v), example: { label: "Do you currently have an active security clearance?", kind: "radio", options: YN } },
      yesno("heldH1B", "common", "Have you ever held H-1B status?", "Have you ever held H-1B status?"),
    ],
  },
  {
    id: "residency", title: "Residency", more: true, entries: [
      yesno("livedInUsThreeOfFive", "facts", "Have you lived in the United States for at least 3 of the past 5 years?", "Have you lived in the United States for at least 3 of the past 5 years?"),
      yesno("residencyAfterCitizenship", "common", "Since your most recent citizenship, have you become a permanent resident of another country?", "Since obtaining your most recent citizenship, did you afterwards become a permanent resident in any other country/region?", "With No and one citizenship, ApplyOS also answers which country came last for export licensing."),
    ],
  },
  {
    id: "conflicts", title: "Agreements and relatives", more: true, entries: [
      yesno("nonCompete", "common", "Are you bound by a non-compete agreement?", "Are you subject to a non-compete agreement?"),
      { ...yesno("relativesAtEmployers", "facts", "Do any relatives work at companies you apply to?", "Do you have any relatives who work at Initech?"), help: "Only \"No\" is filled in. If yes, you answer each one." },
      yesno("governmentOfficial", "common", "Have you been a government official in the past 5 years?", "Are you a government official?"),
      yesno("relativeOfGovernmentOfficial", "common", "Is a close relative a government official?", "Are you a relative of a government official?"),
    ],
  },
  {
    id: "government", title: "Government and other work", more: true, entries: [
      { ...yesno("workedForGovernment", "facts", "Have you ever worked for the U.S. government (civilian)?", "Have you ever worked for the U.S. government?"), help: "Civilian jobs. If you served in the military, leave this unset." },
      yesno("debarred", "facts", "Are you, or have you ever been, debarred or suspended from government contracting?", "Are you now or have you ever been debarred or suspended from participation in government contracting?"),
      { ...yesno("otherPaidWork", "facts", "Will you keep other paid work after starting?", "If you accept a position with Initech, will you also perform work (paid or unpaid) for any other company or entity?"), help: "Forms may say \"paid or unpaid\": choose No only if you will have no other work at all." },
    ],
  },
  {
    id: "holidays-family", title: "Holidays and family", more: true, entries: [
      yesno("holidays", "facts", "Can you work on holidays?", "Are you able to work holidays?"),
      yesno("relativeAtFinancialFirm", "facts", "Does anyone in your household or immediate family work at a trading firm, hedge fund or brokerage?", "Is any member of your household or immediate family currently employed by a proprietary trading firm, hedge fund or brokerage firm?"),
    ],
  },
  {
    id: "other", title: "Less common questions", more: true, entries: [
      yesno("conflictOfInterest", "common", "Do you or a relative have a stake in a competitor, customer or vendor?", "Do you have any conflicts of interest?"),
      yesno("referredBySeniorLeader", "common", "Were you referred by a senior leader at a company you apply to?", "Were you referred by a senior executive?"),
      { id: "aiToolsUsage", store: "common", question: "How often do you use AI tools?", input: "choice", options: opts(AI_USAGE_LEVELS, (v) => AI_NAMES[v] ?? v), example: { label: "How often do you use AI tools?", kind: "radio", options: ["Never", "Occasionally", "Daily"] } },
      { id: "certifications", store: "facts", question: "Which certifications do you hold?", help: "Separate with commas.", input: "list", example: { label: "Which certifications do you hold?", kind: "text" } },
    ],
  },
];

export const SETUP_CATALOG: readonly CatalogEntry[] = SETUP_GROUPS.flatMap((g) => g.entries);
const BY_ID = new Map(SETUP_CATALOG.map((e) => [e.id, e]));
export const catalogEntry = (id: string): CatalogEntry | undefined => BY_ID.get(id);
export const groupOfEntry = (id: string): SetupGroup | undefined => SETUP_GROUPS.find((g) => g.entries.some((e) => e.id === id));

// ---------- current answers ----------

export interface SetupSources {
  resume: ResumeData | null;
  preferences: ApplicationPreferences;
  common: CommonAnswers | null;
  facts: SetupFacts;
  private: SetupPrivate;
}

export interface SavedValue {
  /** The stored values, as the inputs post them. */
  values: string[];
  /** Set when the answer comes from the profile itself, so /setup does not ask it. */
  fromProfile?: boolean;
  /** "I don't have one" was saved. */
  none?: boolean;
}

export const NO_PORTFOLIO_TEXT = "I don't have one";

const LINK_HOSTS: Record<string, RegExp> = { linkedinUrl: /linkedin\.com/i, githubUrl: /github\.com/i };

export function profileLink(id: string, resume: ResumeData | null): string | undefined {
  const links = resume?.basics.links ?? [];
  const host = LINK_HOSTS[id];
  if (host) return links.find((l) => host.test(l.url))?.url;
  return links.find((l) => !/linkedin\.com|github\.com/i.test(l.url))?.url;
}

/** One saved row as /setup shows it and reads it back. */
function lineOf(entry: CatalogEntry, row: unknown): string {
  if (entry.input === "ratings") {
    const r = row as SetupFacts["ratings"][number];
    return `${r.name}: ${r.level}`;
  }
  if (entry.input === "industries") {
    const r = row as SetupFacts["industries"][number];
    return `${r.name.charAt(0).toUpperCase()}${r.name.slice(1)}: ${r.yes ? "yes" : "no"}`;
  }
  if (entry.input === "startMonths") {
    const r = row as SetupFacts["startMonths"][number];
    return `${monthName(r.month)}${r.fullTime ? " full time" : ""}: ${r.yes ? "yes" : "no"}`;
  }
  const r = row as SetupFacts["technologies"][number];
  return `${r.name}: ${r.years}`;
}

/** Answers typed one per line. */
export const isLineInput = (input: SetupInputType): boolean => input === "technologies" || input === "ratings" || input === "industries" || input === "startMonths";

/** Null = not set, which is never the same as "No". */
export function savedValue(entry: CatalogEntry, s: SetupSources): SavedValue | null {
  if (entry.input === "url") {
    const fromProfile = profileLink(entry.id, s.resume);
    if (fromProfile) return { values: [fromProfile], fromProfile: true };
  }
  const store: Record<string, unknown> = entry.store === "common" ? (s.common ?? {}) : entry.store === "preferences" ? s.preferences : entry.store === "facts" ? s.facts : s.private;
  let raw = entry.id === "salaryMin" ? s.preferences.salaryExpectation?.min : store[entry.id];
  if (entry.id === "needsSponsorshipNow") raw ??= s.preferences.requiresSponsorship;
  if (entry.id === "portfolioUrl" && !raw && s.facts.noPortfolio) return { values: [NO_PORTFOLIO_TEXT], none: true };
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "boolean") return { values: [raw ? "yes" : "no"] };
  if (Array.isArray(raw)) {
    if (raw.length === 0) return null;
    return { values: raw.map((v) => (typeof v === "string" ? v : lineOf(entry, v))) };
  }
  if (entry.input === "deadline") {
    const d = raw as { hasDeadline: boolean; date?: string };
    return { values: d.hasDeadline ? ["yes", d.date ?? ""] : ["no"] };
  }
  return { values: [String(raw)] };
}

/** The saved answer in words; null when unset. */
export function answerText(entry: CatalogEntry, saved: SavedValue | null): string | null {
  if (!saved) return null;
  const { values } = saved;
  if (entry.input === "yesno" || entry.input === "onlyYes") return values[0] === "yes" ? "Yes" : "No";
  if (entry.input === "deadline") return values[0] === "yes" ? `Yes${values[1] ? `, ${values[1]}` : ""}` : "No";
  if (entry.input === "choice") return entry.options?.find((o) => o.value === values[0])?.label ?? values[0] ?? null;
  return values.join(isLineInput(entry.input) ? "; " : ", ");
}

// ---------- posted input ----------

export type ParsedAnswer = { ok: true; value: unknown } | { ok: false; error: string };

const bad = (error: string): ParsedAnswer => ({ ok: false, error });
const good = (value: unknown): ParsedAnswer => ({ ok: true, value });
const split = (text: string): string[] => [...new Set(text.split(/[,\n;]/).map((x) => x.trim()).filter(Boolean))];

const YES_NO_RE = /^(yes|no)$/i;

/** "Name: value" lines, the last one of each name winning; null when a line cannot be read. */
function lines<T>(text: string, read: (name: string, value: string) => T | null, key: (row: T) => string): T[] | null {
  const rows = new Map<string, T>();
  for (const line of text.split(/[\n;]/).map((l) => l.trim()).filter(Boolean)) {
    const m = /^(.+?)\s*[:=]\s*(\S+)$/.exec(line);
    const row = m ? read(m[1]!.trim(), m[2]!) : null;
    if (row === null) return null;
    rows.delete(key(row));
    rows.set(key(row), row);
  }
  return [...rows.values()];
}

/** What to store for what was posted. `value: undefined` clears it (unset). Lengths and shapes are checked again by zod. */
export function parseSetupAnswer(entry: CatalogEntry, posted: readonly string[]): ParsedAnswer {
  const values = posted.map((v) => v.trim()).filter(Boolean);
  const first = values[0];
  if (first === undefined) return good(undefined);
  switch (entry.input) {
    case "yesno":
      return first === "yes" || first === "no" ? good(first === "yes") : bad("Choose Yes or No.");
    case "onlyYes":
      return first === "yes" || first === "no" ? good(first === "yes") : bad("Choose Yes or No.");
    case "choice": {
      if (!entry.options?.some((o) => o.value === first)) return bad("Choose one of the options.");
      return good(entry.id === "travelPercent" ? Number(first) : first);
    }
    case "multi": {
      if (values.length > 3 || values.some((v) => !entry.options?.some((o) => o.value === v))) return bad("Choose up to 3 from the list.");
      return good(values);
    }
    case "list": {
      const items = split(first);
      const max = entry.id === "locationPreferences" ? 5 : entry.id === "engineeringInterests" ? 6 : entry.id === "languages" ? 10 : 20;
      const length = entry.id === "certifications" ? 80 : entry.id === "locationPreferences" ? 60 : 40;
      return items.length > max || items.some((i) => i.length > length) ? bad(`Enter at most ${max}, ${length} characters each.`) : good(items);
    }
    case "text": {
      if (entry.id === "residenceState") {
        const region = findRegion(first);
        return region ? good(region.name) : bad("Enter a US state or Canadian province.");
      }
      const max = entry.id === "addressLine1" || entry.id === "addressLine2" ? 120 : entry.id === "referralSource" || entry.id === "referralSecondChoice" ? 80 : entry.id === "preferredName" || entry.id === "county" ? 60 : 40;
      return first.length > max ? bad(`Keep it under ${max} characters.`) : good(first);
    }
    case "url":
      return /^https:\/\/[^\s]+\.[^\s]+$/i.test(first) && first.length <= 200 && URL.canParse(first) ? good(first) : bad("Enter a full address starting with https://");
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(first) && !Number.isNaN(Date.parse(first)) ? good(first) : bad("Enter a date.");
    case "number": {
      const n = Number(first);
      return Number.isInteger(n) && n >= 0 && n <= 10_000_000 ? good(n) : bad("Enter a whole number.");
    }
    case "deadline": {
      if (first === "no") return good({ hasDeadline: false });
      const date = values.find((v) => /^\d{4}-\d{2}-\d{2}$/.test(v));
      return date ? good({ hasDeadline: true, date }) : bad("Enter the date of the deadline.");
    }
    case "technologies": {
      const rows: { name: string; years: number }[] = [];
      for (const line of first.split(/[\n;]/).map((l) => l.trim()).filter(Boolean)) {
        const m = /^(.{1,40}?)\s*[:=]\s*(\d{1,2}(?:\.5)?)$/.exec(line);
        const name = m?.[1]?.trim();
        if (!m || !name || Number(m[2]) > 40) return bad("Write each line like \"React: 2\".");
        const at = rows.findIndex((r) => setupText(r.name) === setupText(name));
        if (at >= 0) rows.splice(at, 1);
        rows.push({ name, years: Number(m[2]) });
      }
      return rows.length > 30 ? bad("Enter at most 30.") : good(rows);
    }
    case "ratings": {
      const rows = lines(first, (name, value) => (/^[1-5]$/.test(value) && name.length <= 40 ? { name: findTerm(name)?.name ?? name, level: Number(value) } : null), (r) => r.name.toLowerCase());
      return rows === null ? bad("Write each line like \"Python: 4\", from 1 to 5.") : rows.length > 30 ? bad("Enter at most 30.") : good(rows);
    }
    case "industries": {
      const rows = lines(first, (name, value) => (YES_NO_RE.test(value) && name.length <= 40 ? { name: industryName(name), yes: /^y/i.test(value) } : null), (r) => r.name);
      return rows === null ? bad("Write each line like \"Healthcare: no\".") : rows.length > 30 ? bad("Enter at most 30.") : good(rows);
    }
    case "startMonths": {
      const rows = lines(first, (name, value) => {
        const month = monthOf(name.replace(/\bfull[- ]time\b/i, "").trim());
        return month && YES_NO_RE.test(value) ? { month, fullTime: /\bfull[- ]time\b/i.test(name), yes: /^y/i.test(value) } : null;
      }, (r) => `${r.month}${r.fullTime}`);
      return rows === null ? bad("Write each line like \"September 2027 full time: yes\".") : rows.length > 24 ? bad("Enter at most 24.") : good(rows);
    }
  }
}

// ---------- which catalog question a wording asks ----------

const RULE_IDS: Record<string, string> = {
  highestEducation: "highestCompletedEducation", offerDeadline: "offerDeadline", ageEighteen: "is18OrOlder", codingLanguage: "preferredCodingLanguage",
  previouslyEmployed: "previouslyEmployedAtEmployer", inOffice: "inOfficeOk", workModel: "inOfficeOk", linkedin: "linkedinUrl", github: "githubUrl",
  githubOrPortfolio: "portfolioUrl", portfolio: "portfolioUrl", website: "portfolioUrl", residenceState: "residenceState", pronouns: "pronouns",
  sponsorshipFuture: "needsSponsorshipFuture", sponsorship: "needsSponsorshipNow", workAuthorization: "authorizedToWorkUS",
  addressLine1: "addressLine1", addressLine2: "addressLine2", county: "county",
  relocation: "willingToRelocate", startDate: "earliestStartDate", salary: "salaryMin", source: "referralSource", spokenLanguages: "languages",
};

const SETUP_IDS: Record<string, string> = {
  eveningsAndWeekends: "weekends", completedDegree: "highestCompletedEducation", workArrangement: "remotePreference",
  noticePeriod: "noticePeriodDays", clearance: "clearanceLevel",
};

/**
 * The catalog question this wording asks, by the same classifiers the mapper uses; null when none. `known` supplies the
 * user's own technology and certification names.
 */
export function catalogIdFor(f: { label: string; kind: string; required: boolean }, known?: { facts: SetupFacts; certificationNames: string[] }): string | null {
  const screening = classifyScreeningQuestion(f.label);
  if (screening) {
    const id = { usCitizen: "usCitizen", citizenshipCountry: "citizenshipCountries", restrictedCountries: "citizenshipCountries", laterResidency: "residencyAfterCitizenship", latestStatusCountry: "citizenshipCountries", heldH1B: "heldH1B", nonCompete: "nonCompete", previouslyApplied: "noOutsideApplications", legalStatus: null, futureOpportunities: null }[screening.topic];
    return id;
  }
  if (isTextingQuestion(f.label)) return "textsOk";
  const setup = classifySetupQuestion(f.label, known ? { setup: known.facts, certificationNames: known.certificationNames } : undefined);
  if (setup) return SETUP_IDS[setup.id] ?? (BY_ID.has(setup.id) ? setup.id : null);
  if (asksNamedYears(f.label)) return "technologies";
  const rule = ruleNameFor(f);
  if (!rule) return null;
  const norm = f.label.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (rule === "compliance") {
    const topic = classifyComplianceQuestion(norm);
    return topic === "anyGovernmentTie" ? "governmentOfficial" : topic;
  }
  if (rule === "rankedPreference") return classifyRanked(norm)?.topic === "location" ? "locationPreferences" : "engineeringInterests";
  return RULE_IDS[rule] ?? null;
}
