/**
 * "Copy my details": what to paste into a form ApplyOS cannot fill. Pure. An allowlist: contact details, links and the
 * everyday saved answers. Never EEO, ID numbers, passwords, a street address or private screening answers.
 */
import type { ApplicationPreferences, CommonAnswers, ResumeData } from "@/db/types";

export interface Detail {
  label: string;
  value: string;
}

const yesNo = (v: boolean | null | undefined): string | null => (v === true ? "Yes" : v === false ? "No" : null);

const day = (iso: string): string => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

const money = (s: { min: number; currency: string }): string => {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: s.currency, maximumFractionDigits: 0 }).format(s.min);
  } catch {
    return `${s.min} ${s.currency}`;
  }
};

export function myDetails(resume: ResumeData, preferences: ApplicationPreferences, common: CommonAnswers): Detail[] {
  const { basics } = resume;
  const rows: Array<[string, string | null | undefined]> = [
    ["Name", basics.fullName],
    ["Email", basics.email],
    ["Phone", basics.phone],
    ["Location", [basics.location.city, basics.location.region].filter(Boolean).join(", ")],
    ...basics.links.map((l): [string, string] => [l.label || "Link", l.url]),
    ["Authorized to work in the US", yesNo(common.authorizedToWorkUS)],
    ["Needs sponsorship now", yesNo(common.needsSponsorshipNow)],
    ["Needs sponsorship later", yesNo(common.needsSponsorshipFuture)],
    ["Earliest start date", preferences.earliestStartDate ? day(preferences.earliestStartDate) : null],
    ["Salary expectation", preferences.salaryExpectation ? money(preferences.salaryExpectation) : null],
    ["Willing to relocate", yesNo(preferences.willingToRelocate)],
    ["How you heard", common.referralSource],
    ["Pronouns", common.pronouns],
    ["Languages", common.languages.join(", ")],
    ["Preferred coding language", common.preferredCodingLanguage],
  ];
  return rows.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}

/** Whether to offer the details beside an application: the user may have to apply on the site themselves. */
export function canApplyByHand(a: {
  status: string;
  failureCode: string | null;
  reason: string | null;
  /** A saved application's ending (domain/ending.ts). */
  ending: string | null;
  notReady: boolean;
  sent: boolean;
}): boolean {
  if (a.notReady) return true;
  if (a.status === "AWAITING_HUMAN") return a.reason === "LOGIN_REQUIRED" || a.reason === "WORKDAY_ACCOUNT";
  if (a.status !== "FAILED" || a.sent) return false;
  if (a.failureCode === "PREPARED") return a.ending === "CANT" || a.ending === "SIGN_IN";
  // After a press nobody knows about, applying again could send it twice.
  return !["SUBMIT_UNKNOWN", "CANCELLED", "POSTING_CLOSED"].includes(a.failureCode ?? "");
}
