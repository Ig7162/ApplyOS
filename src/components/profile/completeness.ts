import type { EditableProfile } from "@/db/profiles";

export interface Completeness {
  percent: number;
  /** What is still empty, in the words of the form. */
  missing: string[];
}

/** A plain checklist over the saved profile: each item counts the same, nothing is estimated. */
export function profileCompleteness(profile: EditableProfile | null): Completeness {
  const basics = profile?.resumeData.basics;
  const common = profile?.commonAnswers;
  const checks: readonly [string, boolean][] = [
    ["Name", Boolean(basics?.fullName)],
    ["Email", Boolean(basics?.email)],
    ["Phone", Boolean(basics?.phone)],
    ["City", Boolean(basics?.location.city)],
    ["A link", Boolean(basics?.links.length)],
    ["Work experience", Boolean(profile?.resumeData.work.length)],
    ["Education", Boolean(profile?.resumeData.education.length)],
    ["Skills", Boolean(profile?.resumeData.skills.length)],
    ["Resume file", Boolean(profile?.baseResumeKey)],
    ["Work authorization answer", typeof common?.authorizedToWorkUS === "boolean"],
    ["Sponsorship answers", typeof common?.needsSponsorshipNow === "boolean" && typeof common.needsSponsorshipFuture === "boolean"],
  ];
  const missing = checks.filter(([, done]) => !done).map(([label]) => label);
  return { percent: Math.round(((checks.length - missing.length) / checks.length) * 100), missing };
}

/** Bullets with no number in their text and no saved impact: a tailored resume has no figure to use for them. */
export function bulletsWithoutMetric(entries: readonly { bullets: readonly { text: string; impact: string }[] }[]): number {
  return entries.flatMap((e) => e.bullets).filter((b) => !/\d/.test(`${b.text} ${b.impact}`)).length;
}
