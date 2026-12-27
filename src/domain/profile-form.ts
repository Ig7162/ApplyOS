import { z } from "zod";
import { findCountry } from "./countries";
import { findRegion } from "./regions";
import { normalizeGpa } from "./saved-choice";
import {
  applicationPreferencesSchema,
  commonAnswersSchema,
  eeoDefaultsSchema,
  resumeDataSchema,
  EEO_ALL_DECLINE,
  type ApplicationPreferences,
  type CommonAnswers,
  type EeoDefaults,
  type ResumeData,
} from "@/db/types";

/** Pure parsing of the profile editor's FormData into validated jsonb payloads. No I/O. */

export interface ParsedProfile {
  resumeData: ResumeData;
  preferences: ApplicationPreferences;
  commonAnswers: CommonAnswers;
  /** What the user chose for EEO, before the server stamps consent time. */
  eeo: { consent: boolean; values: Omit<EeoDefaults, "consentedAt"> };
}

export type ProfileParseResult =
  | { ok: true; value: ParsedProfile }
  | { ok: false; fieldErrors: Record<string, string> };

const MAX_ROWS = 30;

/** Collect `prefix.<n>.<field>` entries into ordered records, dropping rows that are entirely blank. */
export function collectIndexed(fd: FormData, prefix: string): Record<string, string>[] {
  const rows = new Map<number, Record<string, string>>();
  const re = new RegExp(`^${prefix}\\.(\\d{1,3})\\.([A-Za-z]+)$`);
  for (const [key, raw] of fd.entries()) {
    const m = re.exec(key);
    if (!m || typeof raw !== "string") continue;
    const idx = Number(m[1]);
    if (idx >= MAX_ROWS) continue;
    const row = rows.get(idx) ?? {};
    row[m[2]] = raw.trim();
    rows.set(idx, row);
  }
  return [...rows.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, r]) => r)
    .filter((r) => Object.values(r).some((v) => v !== ""));
}

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k);
  return typeof v === "string" ? v.trim() : "";
};
const opt = (v: string): string | undefined => (v === "" ? undefined : v);
const lines = (v: string): string[] =>
  v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 50);
const csv = (v: string): string[] => v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 50);

/** Comma-separated list (languages, offices, interests), trimmed, de-duplicated ignoring case. Too many or too long is left for the schema to reject. */
function parseLanguages(v: string): string[] {
  const seen = new Map<string, string>();
  for (const item of v.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (!seen.has(item.toLowerCase())) seen.set(item.toLowerCase(), item);
  }
  return [...seen.values()];
}

/** "Languages: TypeScript, Go" -> { name, keywords }. A line without a colon is a single skill. */
export function parseSkills(text: string): { name: string; keywords: string[] }[] {
  return lines(text).map((line) => {
    const i = line.indexOf(":");
    if (i === -1) return { name: line, keywords: [] };
    return { name: line.slice(0, i).trim(), keywords: csv(line.slice(i + 1)) };
  });
}

/** "yes"/"no"/"" plus the date and note -> the saved deadline; anything else is left for the schema to reject. */
function parseOfferDeadline(fd: FormData): { hasDeadline: boolean; date?: string; note?: string } | null | string {
  const has = str(fd, "offerDeadline");
  if (has === "") return null;
  if (has === "no") return { hasDeadline: false };
  if (has !== "yes") return has;
  return { hasDeadline: true, date: opt(str(fd, "offerDeadlineDate")), note: opt(str(fd, "offerDeadlineNote").replace(/\s+/g, " ")) };
}

function tri(v: string): boolean | undefined {
  return v === "yes" ? true : v === "no" ? false : undefined;
}

/** Select value -> boolean | null ("" = not set). Anything else is left for the schema to reject. */
function triOrNull(v: string): boolean | null | string {
  return v === "yes" ? true : v === "no" ? false : v === "" ? null : v;
}

/** The chosen countries, without blanks or repeats; a known spelling becomes the listed name. */
function parseCountries(fd: FormData): string[] {
  const chosen = fd.getAll("citizenshipCountries").filter((v): v is string => typeof v === "string" && v.trim() !== "");
  return [...new Set(chosen.map((v) => findCountry(v) ?? v.trim()))];
}

export function parseProfileForm(fd: FormData): ProfileParseResult {
  const links = collectIndexed(fd, "link").map((l) => ({ label: l.label ?? "", url: l.url ?? "" }));
  const work = collectIndexed(fd, "work").map((w) => ({
    company: w.company ?? "",
    title: w.title ?? "",
    location: opt(w.location ?? ""),
    startDate: w.startDate ?? "",
    endDate: opt(w.endDate ?? "") ?? null,
    highlights: lines(w.highlights ?? ""),
  }));
  const education = collectIndexed(fd, "edu").map((e) => ({
    institution: e.institution ?? "",
    degree: opt(e.degree ?? ""),
    field: opt(e.field ?? ""),
    startDate: opt(e.startDate ?? ""),
    endDate: opt(e.endDate ?? ""),
    // An unreadable value is kept as typed so the check below can report it.
    gpa: opt(normalizeGpa(e.gpa ?? "") ?? e.gpa ?? ""),
  }));

  const resume = resumeDataSchema.safeParse({
    schemaVersion: 1,
    basics: {
      fullName: str(fd, "fullName"),
      email: str(fd, "email"),
      phone: opt(str(fd, "phone")),
      location: {
        city: opt(str(fd, "city")),
        region: opt(str(fd, "region")),
        country: str(fd, "country"),
        postalCode: opt(str(fd, "postalCode")),
      },
      links,
      summary: opt(str(fd, "summary")),
    },
    work,
    education,
    skills: parseSkills(str(fd, "skills")),
  });

  const salaryMin = str(fd, "salaryMin");
  const notice = str(fd, "noticePeriodDays");
  const prefs = applicationPreferencesSchema.safeParse({
    workAuthorization: opt(str(fd, "workAuthorization")),
    requiresSponsorship: tri(str(fd, "requiresSponsorship")),
    willingToRelocate: tri(str(fd, "willingToRelocate")),
    remotePreference: opt(str(fd, "remotePreference")),
    salaryExpectation:
      salaryMin === "" ? undefined : { min: Number(salaryMin), currency: str(fd, "salaryCurrency").toUpperCase() || "USD" },
    noticePeriodDays: notice === "" ? undefined : Number(notice),
    earliestStartDate: opt(str(fd, "earliestStartDate")),
  });

  const stateInput = str(fd, "residenceState");
  const region = stateInput === "" ? null : findRegion(stateInput);
  const common = commonAnswersSchema.safeParse({
    authorizedToWorkUS: triOrNull(str(fd, "authorizedToWorkUS")),
    needsSponsorshipNow: triOrNull(str(fd, "needsSponsorshipNow")),
    needsSponsorshipFuture: triOrNull(str(fd, "needsSponsorshipFuture")),
    residenceState: region ? region.name : null,
    referralSource: opt(str(fd, "referralSource")) ?? null,
    pronouns: opt(str(fd, "pronouns")) ?? null,
    previouslyEmployedAtEmployer: triOrNull(str(fd, "previouslyEmployedAtEmployer")),
    inOfficeOk: opt(str(fd, "inOfficeOk")) ?? null,
    languages: parseLanguages(str(fd, "languages")),
    is18OrOlder: triOrNull(str(fd, "is18OrOlder")),
    preferredCodingLanguage: opt(str(fd, "preferredCodingLanguage")) ?? null,
    offerDeadline: parseOfferDeadline(fd),
    locationPreferences: parseLanguages(str(fd, "locationPreferences")),
    openToAnyLocation: fd.get("openToAnyLocation") === "on",
    engineeringInterests: parseLanguages(str(fd, "engineeringInterests")),
    governmentOfficial: triOrNull(str(fd, "governmentOfficial")),
    relativeOfGovernmentOfficial: triOrNull(str(fd, "relativeOfGovernmentOfficial")),
    conflictOfInterest: triOrNull(str(fd, "conflictOfInterest")),
    referredBySeniorLeader: triOrNull(str(fd, "referredBySeniorLeader")),
    aiToolsUsage: opt(str(fd, "aiToolsUsage")) ?? null,
    autoAcknowledge: fd.get("autoAcknowledge") === "on",
    autoAcceptArbitration: fd.get("autoAcceptArbitration") === "on",
    eSignatureName: opt(str(fd, "eSignatureName")) ?? null,
    autoESign: fd.get("autoESign") === "on",
    usCitizen: triOrNull(str(fd, "usCitizen")),
    citizenshipCountries: parseCountries(fd),
    residencyAfterCitizenship: triOrNull(str(fd, "residencyAfterCitizenship")),
    heldH1B: triOrNull(str(fd, "heldH1B")),
    nonCompete: triOrNull(str(fd, "nonCompete")),
    futureOpportunities: triOrNull(str(fd, "futureOpportunities")),
    noOutsideApplications: fd.get("noOutsideApplications") === "on" ? true : null,
  });

  const consent = fd.get("eeoConsent") === "on";
  const eeoValues = eeoDefaultsSchema.omit({ consentedAt: true }).safeParse({
    gender: consent ? str(fd, "eeoGender") || "DECLINE" : "DECLINE",
    raceEthnicity: consent ? (fd.getAll("eeoRace").filter((v): v is string => typeof v === "string").length
      ? fd.getAll("eeoRace").filter((v): v is string => typeof v === "string")
      : "DECLINE") : "DECLINE",
    hispanicLatino: consent ? (tri(str(fd, "eeoHispanic")) ?? "DECLINE") : "DECLINE",
    veteranStatus: consent ? str(fd, "eeoVeteran") || "DECLINE" : "DECLINE",
    disabilityStatus: consent ? str(fd, "eeoDisability") || "DECLINE" : "DECLINE",
  });

  const fieldErrors: Record<string, string> = {};
  if (!resume.success) {
    for (const issue of resume.error.issues) fieldErrors[issue.path.join(".")] = issue.message;
  }
  if (!prefs.success) {
    for (const issue of prefs.error.issues) fieldErrors[`pref.${issue.path.join(".")}`] = issue.message;
  }
  if (!common.success) {
    for (const issue of common.error.issues) fieldErrors[`common.${issue.path.join(".")}`] = issue.message;
    if (common.error.issues.some((issue) => issue.path[0] === "languages")) {
      fieldErrors["common.languages"] = "Enter at most 10 languages, each 40 characters or fewer";
    }
  }
  const fieldIssue = (name: string, message: string) => {
    if (!common.success && common.error.issues.some((issue) => issue.path[0] === name)) fieldErrors[`common.${name}`] = message;
  };
  fieldIssue("locationPreferences", "Enter at most 5 locations, each 60 characters or fewer");
  fieldIssue("engineeringInterests", "Enter at most 6 interests, each 40 characters or fewer");
  fieldIssue("citizenshipCountries", "Choose up to 3 countries from the list");
  fieldIssue("offerDeadline", "Enter a valid date and a note of 200 characters or fewer");
  if (stateInput !== "" && !region) fieldErrors["common.residenceState"] = "Enter a US state or Canadian province (name or two-letter code)";
  education.forEach((e, i) => {
    if (e.gpa !== undefined && normalizeGpa(e.gpa) === null) fieldErrors[`education.${i}.gpa`] = "Enter a number like 3.4 (4.0 or 5.0 scale), or leave it blank";
  });
  if (!eeoValues.success) fieldErrors["eeo"] = "Invalid EEO selection";
  if (!resume.success || !prefs.success || !common.success || !eeoValues.success || Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return { ok: true, value: { resumeData: resume.data, preferences: prefs.data, commonAnswers: common.data, eeo: { consent, values: eeoValues.data } } };
}

/**
 * Decide the EEO record to persist. Consent time is set server-side: kept if the user was already
 * consenting, stamped now on first consent, and cleared (with every answer reset to DECLINE) on withdrawal.
 */
export function resolveEeo(
  choice: ParsedProfile["eeo"],
  existing: Pick<EeoDefaults, "consentedAt"> | null,
  now: Date,
): EeoDefaults {
  if (!choice.consent) return { ...EEO_ALL_DECLINE, consentedAt: null };
  return eeoDefaultsSchema.parse({
    ...choice.values,
    consentedAt: existing?.consentedAt ?? now.toISOString(),
  });
}

export const profileFormSchemaVersion = z.literal(1);
