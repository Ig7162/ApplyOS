import { z } from "zod";
import {
  applicationPreferencesSchema,
  eeoDefaultsSchema,
  resumeDataSchema,
  EEO_ALL_DECLINE,
  type ApplicationPreferences,
  type EeoDefaults,
  type ResumeData,
} from "@/db/types";

/** Pure parsing of the profile editor's FormData into validated jsonb payloads. No I/O. */

export interface ParsedProfile {
  resumeData: ResumeData;
  preferences: ApplicationPreferences;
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

/** "Languages: TypeScript, Go" -> { name, keywords }. A line without a colon is a single skill. */
export function parseSkills(text: string): { name: string; keywords: string[] }[] {
  return lines(text).map((line) => {
    const i = line.indexOf(":");
    if (i === -1) return { name: line, keywords: [] };
    return { name: line.slice(0, i).trim(), keywords: csv(line.slice(i + 1)) };
  });
}

function tri(v: string): boolean | undefined {
  return v === "yes" ? true : v === "no" ? false : undefined;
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
    gpa: opt(e.gpa ?? ""),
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
  if (!eeoValues.success) fieldErrors["eeo"] = "Invalid EEO selection";
  if (!resume.success || !prefs.success || !eeoValues.success) return { ok: false, fieldErrors };

  return { ok: true, value: { resumeData: resume.data, preferences: prefs.data, eeo: { consent, values: eeoValues.data } } };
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
