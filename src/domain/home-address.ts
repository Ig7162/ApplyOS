/** Wordings that ask for the candidate's own street address or county. Pure, client safe. */

const norm = (s: string): string =>
  s.toLowerCase().replace(/\(\s*(required|optional|if applicable)\s*\)/g, " ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim().replace(/ (optional|if applicable)$/, "");

export type HomeAddressPart = "addressLine1" | "addressLine2" | "county";

const OWN = "(?:your )?(?:(?:home|mailing|current|residential|permanent) )?";
const LINE1_RE = new RegExp(`^${OWN}(?:street(?: address)?|address)(?: line)?(?: (?:1|one))?$`);
const LINE2_RE = new RegExp(`^${OWN}(?:(?:street )?address(?: line)? (?:2|two)|(?:apartment|apt|suite|unit)(?: (?:apartment|apt|suite|unit|number|no))*)$`);
const COUNTY_RE = /^(?:(?:your|current|home) )?county(?: parish)?(?: of residence)?$|^(?:what|which) county (?:do|are) you (?:currently )?(?:live|living|reside|residing)(?: in)?$/;

/** Which part of the candidate's own address the whole wording asks for; null when it is not clearly that. */
export function homeAddressPart(label: string): HomeAddressPart | null {
  const n = norm(label);
  return LINE2_RE.test(n) ? "addressLine2" : LINE1_RE.test(n) ? "addressLine1" : COUNTY_RE.test(n) ? "county" : null;
}

/** Broader than homeAddressPart: any wording whose value must be masked and kept from the model and saved answers. */
export function isHomeAddressLabel(label: string): boolean {
  const n = norm(label);
  if (/\b(e ?mail|web ?site|url|ip) address\b/.test(n)) return false;
  return homeAddressPart(label) !== null || /\b(street|address line|(home|mailing|residential|current|permanent) address)\b|^address\b|\bcounty (do|are) you\b|^(your )?county\b/.test(n);
}

export const isPostalCodeLabel = (label: string): boolean => /\b(postal code|zip|zip ?code|postcode|postal zip)\b|^\s*postal\b[\s*:]*(\(.*\))?[\s*]*$/i.test(label.replace(/\//g, " "));

const plain = (t: string): string => ` ${t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/**
 * The one suggestion for the saved ZIP ("28401, Wilmington, NC, New Hanover"): it starts with the code and names the
 * saved city; several (one per county) need the saved county. Null = the user's.
 */
export function chooseZipSuggestion(texts: readonly string[], saved: { postalCode: string; city?: string | undefined; county?: string | undefined }): number | null {
  const zip = saved.postalCode.trim().replace(/^(\d{5})-?\d{4}$/, "$1");
  if (zip === "") return null;
  const exact = texts.flatMap((t, i) => (t.trim() === zip ? [i] : []));
  if (exact.length === 1) return exact[0] ?? null;
  if (!saved.city) return null;
  const city = plain(saved.city);
  let hits = texts.flatMap((t, i) => (t.trim().startsWith(zip) && !/^\d/.test(t.trim().slice(zip.length)) && plain(t).includes(city) ? [i] : []));
  if (hits.length > 1) {
    const county = saved.county ? plain(saved.county.replace(/\s+(county|parish)$/i, "")) : "";
    hits = county ? hits.filter((i) => plain(texts[i] ?? "").replace(/ (county|parish) /g, " ").endsWith(county)) : [];
  }
  return hits.length === 1 ? (hits[0] ?? null) : null;
}

/** A message that only says the box must be filled. */
const REQUIRED_ONLY = /\b(is required|required field|field is required|cannot be (blank|empty)|please (enter|fill|complete))\b|^\W*required\W*$/i;

/**
 * After the user's own street line was left in its box: does the site object? What it said before anything was typed is
 * not an objection, nor is a "required" mark it already showed on the empty box.
 */
export function streetRefused(before: { invalid?: boolean; error?: string }, after: { invalid?: boolean; error?: string }): boolean {
  if (after.error && after.error !== before.error) return !(REQUIRED_ONLY.test(after.error) && (before.invalid === true || before.error !== undefined));
  return !after.error && after.invalid === true && before.invalid !== true;
}
