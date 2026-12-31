/** US states, DC, Puerto Rico and Canadian provinces/territories: pure lookup for state questions and location boxes. */

export interface Region {
  name: string;
  code: string;
}

export const REGIONS: readonly Region[] = [
  { name: "Alabama", code: "AL" }, { name: "Alaska", code: "AK" }, { name: "Arizona", code: "AZ" }, { name: "Arkansas", code: "AR" },
  { name: "California", code: "CA" }, { name: "Colorado", code: "CO" }, { name: "Connecticut", code: "CT" }, { name: "Delaware", code: "DE" },
  { name: "District of Columbia", code: "DC" }, { name: "Florida", code: "FL" }, { name: "Georgia", code: "GA" }, { name: "Hawaii", code: "HI" },
  { name: "Idaho", code: "ID" }, { name: "Illinois", code: "IL" }, { name: "Indiana", code: "IN" }, { name: "Iowa", code: "IA" },
  { name: "Kansas", code: "KS" }, { name: "Kentucky", code: "KY" }, { name: "Louisiana", code: "LA" }, { name: "Maine", code: "ME" },
  { name: "Maryland", code: "MD" }, { name: "Massachusetts", code: "MA" }, { name: "Michigan", code: "MI" }, { name: "Minnesota", code: "MN" },
  { name: "Mississippi", code: "MS" }, { name: "Missouri", code: "MO" }, { name: "Montana", code: "MT" }, { name: "Nebraska", code: "NE" },
  { name: "Nevada", code: "NV" }, { name: "New Hampshire", code: "NH" }, { name: "New Jersey", code: "NJ" }, { name: "New Mexico", code: "NM" },
  { name: "New York", code: "NY" }, { name: "North Carolina", code: "NC" }, { name: "North Dakota", code: "ND" }, { name: "Ohio", code: "OH" },
  { name: "Oklahoma", code: "OK" }, { name: "Oregon", code: "OR" }, { name: "Pennsylvania", code: "PA" }, { name: "Rhode Island", code: "RI" },
  { name: "South Carolina", code: "SC" }, { name: "South Dakota", code: "SD" }, { name: "Tennessee", code: "TN" }, { name: "Texas", code: "TX" },
  { name: "Utah", code: "UT" }, { name: "Vermont", code: "VT" }, { name: "Virginia", code: "VA" }, { name: "Washington", code: "WA" },
  { name: "West Virginia", code: "WV" }, { name: "Wisconsin", code: "WI" }, { name: "Wyoming", code: "WY" },
  { name: "Puerto Rico", code: "PR" },
  { name: "Alberta", code: "AB" }, { name: "British Columbia", code: "BC" }, { name: "Manitoba", code: "MB" }, { name: "New Brunswick", code: "NB" },
  { name: "Newfoundland and Labrador", code: "NL" }, { name: "Northwest Territories", code: "NT" }, { name: "Nova Scotia", code: "NS" },
  { name: "Nunavut", code: "NU" }, { name: "Ontario", code: "ON" }, { name: "Prince Edward Island", code: "PE" }, { name: "Quebec", code: "QC" },
  { name: "Saskatchewan", code: "SK" }, { name: "Yukon", code: "YT" },
];

/** Finds a region by full name or two-letter code (case-insensitive, trimmed). Null when it is not one of them. */
export function findRegion(input: string): Region | null {
  const t = input.trim().toLowerCase();
  if (!t) return null;
  return REGIONS.find((r) => r.name.toLowerCase() === t || r.code.toLowerCase() === t) ?? null;
}

const CANADIAN_CODES: ReadonlySet<string> = new Set(["AB", "BC", "MB", "NB", "NL", "NT", "NS", "NU", "ON", "PE", "QC", "SK", "YT"]);

/** The two-letter code of a US state, DC or Puerto Rico, given its name or code. Null for anything else. */
export function usStateCode(input: string): string | null {
  const region = findRegion(input);
  return region && !CANADIAN_CODES.has(region.code) ? region.code : null;
}

/** Each state (and DC) with the ones it touches, each pair written once. */
const BORDERS: Readonly<Record<string, string>> = {
  AL: "FL GA MS TN", AZ: "CA CO NM NV UT", AR: "LA MO MS OK TN TX", CA: "NV OR", CO: "KS NE NM OK UT WY", CT: "MA NY RI", DE: "MD NJ PA", DC: "MD VA", FL: "GA",
  GA: "NC SC TN", ID: "MT NV OR UT WA WY", IL: "IA IN KY MI MO WI", IN: "KY MI OH", IA: "MN MO NE SD WI", KS: "MO NE OK", KY: "MO OH TN VA WV", LA: "MS TX", ME: "NH",
  MD: "PA VA WV", MA: "NH NY RI VT", MI: "MN OH WI", MN: "ND SD WI", MS: "TN", MO: "NE OK TN", MT: "ND SD WY", NE: "SD WY", NV: "OR UT", NH: "VT", NJ: "NY PA",
  NM: "OK TX UT", NY: "PA RI VT", NC: "SC TN VA", ND: "SD", OH: "PA WV", OK: "TX", OR: "WA", PA: "WV", SD: "WY", TN: "VA", UT: "WY", VA: "WV",
};

/** Do these two states (codes) touch? */
export function areNeighbours(a: string, b: string): boolean {
  const touches = (x: string, y: string) => (BORDERS[x] ?? "").split(" ").includes(y);
  return touches(a, b) || touches(b, a);
}
