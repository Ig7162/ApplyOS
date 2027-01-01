/**
 * "Handoff killer": the questions that stop runs most often, across every site, so they can be answered once. Pure.
 * Works on labels, kinds, outcomes and option texts of past run reports, never on values.
 */
import { isFollowUpLabel } from "./follow-up";
import { classifyScreeningQuestion } from "./saved-screening";
import { homeAddressPart } from "./home-address";
import { isSignatureDateLabel, isSignatureLabel } from "./acknowledgments";
import { aiBlockReason, type AiBlockReason, type AiQuestionKind } from "./ai-answer";
import type { CandidateAnswers } from "./candidate-answers";
import { REPORT_MAX_OPTIONS } from "./fill-report";
import { openToUser } from "./fill-recheck";
import { isDeadlineQuestion, isEeoLabel, isOfficeAttendanceLabel, isSpokenLanguageLabel, isStartDateLabel, isOfficeChoiceLabel, normalizeLabel } from "./form-field-mapping";
import {
  compatible,
  FOLLOW_UP_RE,
  isAboutOneJob,
  isLearnableQuestion,
  learnedKindSchema,
  NOT_REUSABLE_RE,
  PER_JOB_RE,
  type LearnedAnswer,
  type LearnedKind,
} from "./learned-answers";
import { isOneTimeCodeLabel, isSignatureBlockLabel, isUnlabelledField, scrubLabel } from "./label-safety";
import { profileAnswers, type PastEntry, type PastReport } from "./question-forecast";

export const MAX_TOP_QUESTIONS = 10;

export interface ProfileFix {
  /** What to fill in, as the profile page names it. */
  field: string;
  href: string;
}

export type TopQuestion = {
  /** Stable id of the question, used to name its input. */
  key: string;
  label: string;
  labelKey: string;
  /** The applications it stopped. */
  applicationIds: string[];
} & (
  | {
      mode: "answer";
      kind: LearnedKind;
      /** Option texts from the newest report that has them. */
      options: string[];
      yesNo: boolean;
      /** The newest application that asked: recorded as the answer's source. */
      sourceApplicationId: string;
    }
  | { mode: "profile"; fix: ProfileFix }
  | { mode: "yourself"; reason: string }
);

const anchor = (tab: "basics" | "experience" | "answers", id: string) => `/profile?tab=${tab}#${id}`;
const COMMON = anchor("answers", "common-answers");
const PREFS = anchor("answers", "application-preferences");
const BASICS = anchor("basics", "profile-basics");
const EDUCATION = anchor("experience", "profile-education");

type Hint = ProfileFix & { test: (n: string, label: string) => boolean; missing: (a: Partial<CandidateAnswers>) => boolean };

const re = (pattern: RegExp) => (n: string) => pattern.test(n);
const hint = (field: string, href: string, test: Hint["test"], missing: Hint["missing"]): Hint => ({ field, href, test, missing });

/** First match wins. A hint is only shown while its field is empty. */
const screening = (topic: string) => (_n: string, label: string) => classifyScreeningQuestion(label)?.topic === topic;
const ELIGIBILITY = "/setup?g=citizenship";

const HINTS: readonly Hint[] = [
  hint("Keep me in mind for other roles (a permission)", "/setup/permissions", screening("futureOpportunities"), (a) => a.futureOpportunities === undefined),
  hint("Applying only through ApplyOS", "/setup?g=applications", screening("previouslyApplied"), (a) => !a.noOutsideApplications),
  hint("Permanent residency since your citizenship", "/setup?g=residency", screening("laterResidency"), (a) => a.residencyAfterCitizenship === undefined),
  hint("Countries of citizenship", ELIGIBILITY, screening("latestStatusCountry"), (a) => !a.citizenshipCountries),
  hint("Permanent residency since your citizenship", "/setup?g=residency", screening("latestStatusCountry"), (a) => a.residencyAfterCitizenship === undefined),
  hint("Sponsorship", COMMON, re(/\beligible\b.*\bimmediately\b/), (a) => a.authorizedToWorkInUS === true && a.requiresSponsorship === undefined),
  hint("Future sponsorship", COMMON, re(/\bsponsorship\b.*\b(future|at any point|maintain)\b|\bfuture\b.*\bsponsorship\b/), (a) => a.requiresSponsorshipFuture === undefined),
  hint("Sponsorship", COMMON, re(/\bsponsor(ship)?\b|\bvisa\b/), (a) => a.requiresSponsorship === undefined),
  hint("Work authorization", COMMON, re(/\bauthori[sz]ed to work\b|\blegally (eligible|entitled|authori[sz]ed)\b|\beligible to work\b|\bright to work\b/), (a) => a.authorizedToWorkInUS === undefined),
  hint("Pronouns", COMMON, re(/\bpronouns?\b/), (a) => !a.pronouns),
  hint("How you hear about jobs", COMMON, re(/\b(how|where) did you (first )?(hear|find|learn)\b|\bhow you heard\b/), (a) => !a.referralSource),
  hint("Languages you speak", COMMON, (_n, label) => isSpokenLanguageLabel(label), (a) => !a.languages),
  hint("Preferred coding language", COMMON, re(/\b(coding|programming) language\b/), (a) => !a.preferredCodingLanguage),
  hint("Offer deadline", COMMON, (_n, label) => isDeadlineQuestion(label), (a) => !a.offerDeadline),
  hint("Office locations", COMMON, (_n, label) => isOfficeChoiceLabel(label), (a) => !a.locationPreferences),
  hint("Willing to work in the office", COMMON, (n) => isOfficeAttendanceLabel(n), (a) => !a.inOfficeOk),
  hint("18 or older", COMMON, re(/\b18\b|\beighteen\b|\blegal age\b/), (a) => a.is18OrOlder === undefined),
  hint("Previously worked there", COMMON, re(/\b(previously|formerly|ever)\b.*\b(employed|worked)\b/), (a) => a.previouslyEmployedAtEmployer === undefined),
  hint("State of residence", COMMON, re(/\b(state|province)\b.*\b(reside|live)\b|\breside\b.*\b(state|province)\b/), (a) => !a.residenceState),
  hint("Willing to relocate", PREFS, re(/\brelocat/), (a) => a.willingToRelocate === undefined),
  hint("Earliest start date", PREFS, (n) => isStartDateLabel(n), (a) => !a.earliestStartDate),
  hint("Minimum salary", PREFS, re(/\b(salary|compensation|pay expectations?|(desired|expected) pay|pay requirements?)\b/), (a) => a.salaryMin === undefined),
  hint("GPA", EDUCATION, re(/\bgpa\b|\bgrade point average\b/), (a) => !a.gpa),
  hint("Degree", EDUCATION, re(/\bdegree\b/), (a) => !a.degree),
  hint("School", EDUCATION, re(/\b(school|university|college)\b/), (a) => !a.school),
  hint("Field of study", EDUCATION, re(/^(discipline|field of study|major)$/), (a) => !a.educationField),
  hint("LinkedIn link", BASICS, re(/\blinkedin\b/), (a) => !a.linkedinUrl),
  hint("GitHub link", BASICS, re(/\bgithub\b/), (a) => !a.githubUrl),
  hint("Portfolio or website link", BASICS, re(/\bportfolio\b|\bwebsite\b/), (a) => !a.portfolioUrl && !a.websiteUrl && !a.noPortfolio),
  hint("Phone", BASICS, re(/\b(phone|mobile|telephone)\b/), (a) => !a.phone),
  hint("Street address or county (Setup, Where you live)", "/setup?g=where-you-live", (_n, label) => homeAddressPart(label) !== null, (a) => !a.addressLine1 || !a.county),
  hint("Postal code", BASICS, re(/\b(postal code|zip|zip ?code|postcode|postal zip)\b|^postal$/), (a) => !a.postalCode),
  hint("City", BASICS, re(/\bcity\b|^(current |your )?location$/), (a) => !a.city),
  hint("State / region", BASICS, re(/^(state|province|state province|region)( of residence)?$/), (a) => !a.region),
  hint("Country", BASICS, re(/\bcountry\b/), (a) => !a.country),
];

/** A profile with everything set: tells whether filling in the profile could answer a wording at all. */
const PROBE: CandidateAnswers = {
  firstName: "A", lastName: "B", fullName: "A B", email: "a@example.com", phone: "5550100", city: "Raleigh", region: "NC",
  country: "US", postalCode: "27601", addressLine1: "1 Main St", addressLine2: "Apt 1", county: "Wake", linkedinUrl: "https://linkedin.com/in/a", githubUrl: "https://github.com/a",
  portfolioUrl: "https://example.com", websiteUrl: "https://example.com", school: "State University", degree: "Bachelor of Science",
  educationField: "Computer Science", educationStart: "2022-08", educationEnd: "2026-12", gpa: "3.5", is18OrOlder: true,
  preferredCodingLanguage: "Python", authorizedToWorkInUS: true, requiresSponsorship: false, requiresSponsorshipFuture: false,
  residenceState: "North Carolina", referralSource: "LinkedIn", pronouns: "they/them", previouslyEmployedAtEmployer: false,
  languages: ["English"], willingToRelocate: true, offerDeadline: { hasDeadline: false }, locationPreferences: ["Raleigh"],
  inOfficeOk: "onsite_ok", earliestStartDate: "2027-01-04", salaryMin: 1,
  futureOpportunities: true, noOutsideApplications: true, appliedCompanyKeys: new Set<string>(), citizenshipCountries: ["United States"], residencyAfterCitizenship: false,
};

const BLOCK_REASONS: Partial<Record<AiBlockReason, string>> = {
  EEO: "Voluntary self-identification is always yours",
  ATTESTATION: "Agreements and statements to an employer are always yours",
  CHECKBOX: "Consent boxes are always yours",
  CLEARANCE: "Clearance questions are always yours",
  COMPENSATION: "Pay questions are answered per job",
  PERSONAL: "Personal details are never saved as answers",
  DATE: "Dates are never saved as answers",
  LEGAL_STATUS: "Legal status is never saved from a form",
};

/** The profile field that would answer this wording and is still empty, else null (also used by domain/xray.ts). */
export function profileFixFor(label: string, answers: CandidateAnswers | null): ProfileFix | null {
  const key = normalizeLabel(scrubLabel(label));
  const found = HINTS.find((h) => h.test(key, label) && h.missing(answers ?? {}));
  return found ? { field: found.field, href: found.href } : null;
}

export function yourselfReason(entry: Pick<PastEntry, "label" | "kind" | "options">): string {
  const n = normalizeLabel(entry.label);
  if (isEeoLabel(entry.label)) return "Voluntary self-identification is always yours";
  if (isSignatureLabel(entry.label) || isSignatureDateLabel(entry.label)) return "Signatures are always yours";
  if (PER_JOB_RE.test(n)) return "Written fresh for each job";
  if (isAboutOneJob(entry)) return "About this job only";
  if (NOT_REUSABLE_RE.test(n)) return "About one employer or another person";
  if (FOLLOW_UP_RE.test(n) || isFollowUpLabel(n)) return "Depends on the question before it";
  const kind = (learnedKindSchema.safeParse(entry.kind).data ?? entry.kind) as AiQuestionKind;
  const blocked = aiBlockReason(
    { label: entry.label, kind, ...(entry.options ? { options: [...entry.options] } : {}) },
    { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true },
  );
  return (blocked && BLOCK_REASONS[blocked]) || "ApplyOS never saves this kind of answer";
}

const family = (kind: string): string => {
  if (kind === "text" || kind === "textarea" || kind === "url") return "text";
  if (kind === "select" || kind === "radio" || kind === "yesno" || kind === "combobox") return "choice";
  return kind;
};

const YES_NO_START_RE = /^(are|do|does|did|have|has|will|would|can|could|is|were|was|may)\b/;

function looksYesNo(kind: LearnedKind, labelKey: string, options: readonly string[]): boolean {
  if (options.length > 0 || kind === "textarea" || kind === "url" || kind === "checkboxes") return false;
  return kind === "yesno" || (YES_NO_START_RE.test(labelKey) && !/\bor\b/.test(labelKey));
}

/** `history` is newest first. Ordered by applications stopped, then by how recently it was asked. */
export function topQuestions(input: {
  history: readonly PastReport[];
  learned: readonly LearnedAnswer[];
  answers: CandidateAnswers | null;
}): TopQuestion[] {
  interface Group { entry: PastEntry; labelKey: string; source: string; options: readonly string[]; apps: Set<string> }
  const groups = new Map<string, Group>();
  for (const report of input.history) {
    for (const entry of report.entries) {
      if (!openToUser(entry) || entry.kind === "file" || isOneTimeCodeLabel(entry.label) || isUnlabelledField(entry.label) || isSignatureBlockLabel(entry.label)) continue;
      const labelKey = normalizeLabel(scrubLabel(entry.label));
      if (labelKey === "") continue;
      const key = `${labelKey}|${family(entry.kind)}`;
      const group = groups.get(key);
      if (!group) {
        groups.set(key, { entry, labelKey, source: report.applicationId, options: entry.options ?? [], apps: new Set([report.applicationId]) });
      } else {
        group.apps.add(report.applicationId);
        if (group.options.length === 0 && entry.options) group.options = entry.options;
      }
    }
  }

  const out = [...groups].flatMap(([key, g]): TopQuestion[] => {
    const { labelKey } = g;
    const entry: PastEntry = g.options.length > 0 ? { ...g.entry, options: [...g.options] } : g.entry;
    const kind = learnedKindSchema.safeParse(entry.kind);
    // A cut-off label could never be matched to the form's question again.
    const learnable = kind.success && !entry.label.endsWith("…") && isLearnableQuestion({ label: entry.label, kind: entry.kind, options: entry.options });
    if (learnable && input.learned.some((a) => a.labelKey === labelKey && compatible(a.kind, entry.kind))) return [];
    if (input.answers && profileAnswers(entry, input.answers)) return [];

    const base = { key, label: scrubLabel(entry.label), labelKey, applicationIds: [...g.apps] };
    const never = isEeoLabel(entry.label) || isSignatureLabel(entry.label) || isSignatureDateLabel(entry.label) || PER_JOB_RE.test(labelKey);
    const found = never ? undefined : HINTS.find((h) => h.test(labelKey, entry.label) && h.missing(input.answers ?? {}));
    if (found && profileAnswers(entry, PROBE)) return [{ ...base, mode: "profile", fix: { field: found.field, href: found.href } }];
    if (!learnable) return [{ ...base, mode: "yourself", reason: yourselfReason(entry) }];
    // A list that hit the report's cap may be cut short: the user types the option instead.
    const options = g.options.length < REPORT_MAX_OPTIONS ? [...g.options] : [];
    return [{ ...base, mode: "answer", kind: kind.data, options, yesNo: looksYesNo(kind.data, labelKey, g.options), sourceApplicationId: g.source }];
  });

  // Stable sort: equal counts keep the newest-first order they were found in.
  return out.sort((a, b) => b.applicationIds.length - a.applicationIds.length).slice(0, MAX_TOP_QUESTIONS);
}

/** The ones the user can do something about once. */
export const fixableOnce = (questions: readonly TopQuestion[]) => questions.filter((q) => q.mode !== "yourself");

export const stoppedApplications = (questions: readonly TopQuestion[]): number => new Set(questions.flatMap((q) => q.applicationIds)).size;
