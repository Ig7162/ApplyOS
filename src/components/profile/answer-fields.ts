/** Pure rules for the Answers tab: which group a field is in, and which answers are still "Not set". */
import type { EditableProfile } from "@/db/profiles";
import type { TopQuestion } from "@/domain/handoff-killer";

export const ANSWER_GROUPS = [
  { id: "eligibility", label: "Work eligibility" },
  { id: "screening", label: "Screening" },
  { id: "location", label: "Location & office" },
  { id: "preferences", label: "Preferences" },
  { id: "runs", label: "Saved from runs" },
  { id: "agreements", label: "Agreements" },
  { id: "eeo", label: "Self-identification" },
] as const;
export type AnswerGroupId = (typeof ANSWER_GROUPS)[number]["id"];

/** The questions most applications ask: only these get the amber "Not set" and are counted. The rest are optional. */
export const COUNTED = {
  authorizedToWorkUS: "eligibility",
  needsSponsorshipNow: "eligibility",
  needsSponsorshipFuture: "eligibility",
  usCitizen: "eligibility",
  citizenshipCountries: "eligibility",
  is18OrOlder: "eligibility",
  residencyAfterCitizenship: "eligibility",
  heldH1B: "eligibility",
  previouslyEmployedAtEmployer: "screening",
  nonCompete: "screening",
  referralSource: "screening",
  languages: "screening",
  residenceState: "location",
  inOfficeOk: "location",
  willingToRelocate: "location",
  earliestStartDate: "preferences",
} as const satisfies Record<string, AnswerGroupId>;
export type CountedField = keyof typeof COUNTED;

const empty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/** The counted questions with no saved answer. */
export function unsetAnswers(profile: EditableProfile | null): ReadonlySet<CountedField> {
  const saved: Record<string, unknown> = { ...profile?.preferences, ...profile?.commonAnswers };
  return new Set((Object.keys(COUNTED) as CountedField[]).filter((name) => empty(saved[name])));
}

export function unsetByGroup(unset: ReadonlySet<CountedField>): Partial<Record<AnswerGroupId, number>> {
  const out: Partial<Record<AnswerGroupId, number>> = {};
  for (const name of unset) out[COUNTED[name]] = (out[COUNTED[name]] ?? 0) + 1;
  return out;
}

/** Basics and Experience: the same kind of count, over what the profile form and the resume file hold. */
export function unsetOnTabs(profile: EditableProfile | null): { basics: number; experience: number } {
  const basics = profile?.resumeData.basics;
  const count = (checks: readonly unknown[]) => checks.filter((v) => empty(v)).length;
  return {
    basics: count([basics?.fullName, basics?.email, basics?.phone, basics?.location.city, basics?.links]),
    experience: count([profile?.resumeData.work, profile?.resumeData.education, profile?.resumeData.skills, profile?.baseResumeKey]),
  };
}

/** The handoff killer's "fix it in your profile" fields, by the name of the answer they point at. */
const PROFILE_FIX_FIELDS: Readonly<Record<string, string>> = {
  "Future sponsorship": "needsSponsorshipFuture",
  Sponsorship: "needsSponsorshipNow",
  "Work authorization": "authorizedToWorkUS",
  Pronouns: "pronouns",
  "How you hear about jobs": "referralSource",
  "Languages you speak": "languages",
  "Preferred coding language": "preferredCodingLanguage",
  "Offer deadline": "offerDeadline",
  "Office locations": "locationPreferences",
  "Willing to work in the office": "inOfficeOk",
  "18 or older": "is18OrOlder",
  "Previously worked there": "previouslyEmployedAtEmployer",
  "State of residence": "residenceState",
  "Willing to relocate": "willingToRelocate",
  "Earliest start date": "earliestStartDate",
  "Minimum salary": "salaryMin",
};

/** Field name to the applications that stopped on a question it would answer (from the handoff killer's reading). */
export function stoppedByField(questions: readonly TopQuestion[]): Record<string, string[]> {
  const out: Record<string, Set<string>> = {};
  for (const q of questions) {
    if (q.mode !== "profile") continue;
    const name = PROFILE_FIX_FIELDS[q.fix.field];
    if (!name) continue;
    const ids = (out[name] ??= new Set());
    for (const id of q.applicationIds) ids.add(id);
  }
  return Object.fromEntries(Object.entries(out).map(([name, ids]) => [name, [...ids]]));
}

const PREFERENCE_GROUP: Readonly<Record<string, AnswerGroupId>> = {
  workAuthorization: "eligibility",
  requiresSponsorship: "eligibility",
  willingToRelocate: "location",
  remotePreference: "location",
};
const COMMON_GROUP: Readonly<Record<string, AnswerGroupId>> = {
  ...COUNTED,
  residenceState: "location",
  inOfficeOk: "location",
  locationPreferences: "location",
  openToAnyLocation: "location",
  offerDeadline: "preferences",
  engineeringInterests: "preferences",
  eSignatureName: "agreements",
};

/** The group holding the field a server error names (`common.pronouns`, `pref.noticePeriodDays`, `eeo`). */
export function groupOfError(key: string): AnswerGroupId | null {
  if (key === "eeo") return "eeo";
  const [kind, name = ""] = key.split(".");
  if (kind === "pref") return PREFERENCE_GROUP[name] ?? "preferences";
  if (kind === "common") return COMMON_GROUP[name] ?? "screening";
  return null;
}
