/**
 * Where a past employer is and why the user left, as typed on /setup, for forms that ask it per job (Paylocity,
 * Workday). Pure. Only what the user saved for that job is ever answered: never the candidate's own address, never a
 * guess, never the model.
 */
import type { EmployerDetails } from "@/db/types";
import { companyKey } from "./company-match";
import { findRegion } from "./regions";

export type EmployerField = "addressLine1" | "addressLine2" | "city" | "state" | "zip" | "county" | "country" | "reasonForLeaving";

/** Jobs have no stored id: company and start date survive a profile save, and a changed or removed job drops its details. */
export function employerKey(job: { company: string; startDate: string }): string {
  return `${companyKey(job.company) || job.company.trim().toLowerCase()}|${job.startDate}`;
}

const WHOSE = "(?:(?:company|employer|employers) )?";
const PATTERNS: ReadonlyArray<readonly [EmployerField, RegExp]> = [
  ["addressLine1", new RegExp(`^${WHOSE}(?:street )?address(?: line)?(?: 1)?$|^${WHOSE}street$`)],
  ["addressLine2", new RegExp(`^${WHOSE}(?:street )?address(?: line)? 2$`)],
  ["city", new RegExp(`^${WHOSE}(?:city|town)$`)],
  ["state", new RegExp(`^${WHOSE}(?:state|province|state province|state or province)$`)],
  ["zip", new RegExp(`^${WHOSE}(?:zip|zip code|zipcode|postal code|postcode|zip postal code|postal|postal zip)$`)],
  ["county", new RegExp(`^${WHOSE}county$`)],
  ["country", new RegExp(`^${WHOSE}country$`)],
  ["reasonForLeaving", /^reason (?:for )?(?:leaving|departure)$|^reason you left$|^why did you leave(?: this (?:job|position|company|employer))?$/],
];

const ENTRY_SUFFIX_RE = /\s*\(\s*work experience \d+\s*\)\s*\*?\s*$/i;
const clean = (label: string): string =>
  label.replace(ENTRY_SUFFIX_RE, "").toLowerCase().replace(/\(\s*(required|optional)\s*\)/g, " ").replace(/['\u2019]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Which saved detail this label asks for (with or without the entry suffix), else null. */
export function employerDetailField(label: string): EmployerField | null {
  const n = clean(label);
  return PATTERNS.find(([, re]) => re.test(n))?.[0] ?? null;
}

/** A box of a work-history entry that holds an employer's address, or why the user left: kept from the model. */
export function isEmployerDetailLabel(label: string): boolean {
  const field = employerDetailField(label);
  return field === "reasonForLeaving" || (field !== null && ENTRY_SUFFIX_RE.test(label));
}

/** Shown in a report as "***": the street, city, ZIP and county of a past employer. */
export function isEmployerAddressLabel(label: string): boolean {
  const field = employerDetailField(label);
  return ENTRY_SUFFIX_RE.test(label) && field !== null && field !== "state" && field !== "country" && field !== "reasonForLeaving";
}

/**
 * The answer for one box of a saved job's entry. null = not an employer-detail box; undefined = it is one, but the user
 * saved nothing for it. `alt` holds other spellings to match against options.
 */
export function employerDetailAnswer(label: string, details: EmployerDetails | undefined): { value: string; alt: string[] } | null | undefined {
  const field = employerDetailField(label);
  if (field === null) return null;
  if (!details) return undefined;
  if (field === "state") {
    if (!details.state) return undefined;
    const region = findRegion(details.state);
    return region ? { value: region.name, alt: [region.code] } : { value: details.state, alt: [] };
  }
  if (field === "country") {
    const country = details.country || "United States";
    return /^(us|usa|u\.s\.a?\.?|united states( of america)?)$/i.test(country)
      ? { value: "United States", alt: ["United States of America", "USA", "US"] }
      : { value: country, alt: [] };
  }
  const value = details[field];
  return value ? { value, alt: [] } : undefined;
}
