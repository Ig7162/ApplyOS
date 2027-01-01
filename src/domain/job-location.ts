import { hasWord } from "./job-text";

/** How well a posting's location fits the user. Higher index is better. */
export const LOCATION_TIERS = ["OTHER", "US", "REMOTE_US", "PREFERRED_STATE", "PREFERRED_CITY"] as const;
export type LocationTier = (typeof LOCATION_TIERS)[number];

export interface LocationInput {
  readonly text: string;
  /** ISO code or name when the job board provides one. */
  readonly country?: string | null;
  readonly remoteFlag?: boolean | null;
}

export interface LocationPrefs {
  readonly cities: readonly string[];
  readonly states: readonly string[];
}

export interface LocationVerdict {
  readonly tier: LocationTier;
  readonly remote: boolean;
}

const US_STATES: Readonly<Record<string, string>> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

const FOREIGN = [
  "canada", "toronto", "vancouver", "montreal", "ottawa", "calgary", "united kingdom", "uk", "london", "england", "scotland", "ireland",
  "dublin", "germany", "berlin", "munich", "france", "paris", "netherlands", "amsterdam", "spain", "madrid", "barcelona", "portugal",
  "lisbon", "poland", "warsaw", "india", "bangalore", "bengaluru", "hyderabad", "pune", "mumbai", "delhi", "chennai", "singapore",
  "japan", "tokyo", "australia", "sydney", "melbourne", "brazil", "sao paulo", "mexico", "argentina", "colombia", "chile", "israel",
  "tel aviv", "china", "beijing", "shanghai", "hong kong", "korea", "seoul", "emea", "apac", "latam", "europe", "philippines", "vietnam",
  "uae", "dubai", "nigeria", "kenya", "south africa", "romania", "sweden", "stockholm", "denmark", "copenhagen", "norway", "finland",
  "switzerland", "zurich", "italy", "milan", "turkey", "istanbul", "new zealand", "taiwan", "indonesia", "czech", "prague", "ukraine",
  "lithuania", "estonia", "serbia", "bulgaria", "hungary", "budapest", "belgium", "brussels", "austria", "vienna", "greece", "pakistan",
  "bangladesh", "egypt", "saudi arabia", "costa rica", "peru", "uruguay", "thailand", "malaysia", "kuala lumpur",
];

// State codes that double as country codes: after these cities they mean the country.
const COUNTRY_CODE_CITIES: Readonly<Record<string, readonly string[]>> = {
  CA: ["toronto", "vancouver", "montreal", "ottawa", "calgary"],
  DE: ["berlin", "munich"],
  IL: ["tel aviv"],
  IN: ["bangalore", "bengaluru", "hyderabad", "pune", "mumbai", "delhi", "chennai"],
};

/** "City, ST" or "City, State" with no foreign place after it: "Vienna, VA" is not Austria. */
function namesUsStateAfterCity(part: string): boolean {
  const [city = "", ...rest] = part.split(",");
  const after = rest.join(",").trim();
  const code = /^([A-Z]{2})(?![A-Za-z])/.exec(after)?.[1];
  if (code && US_STATES[code]) {
    if (COUNTRY_CODE_CITIES[code]?.some((c) => hasWord(city, c))) return false;
    return !mentionsForeign(after.slice(code.length));
  }
  const lower = after.toLowerCase();
  const name = Object.values(US_STATES).find((n) => lower.startsWith(n.toLowerCase()) && !/^[a-z]/.test(lower.slice(n.length)));
  return name !== undefined && !mentionsForeign(after.slice(name.length));
}

function isForeign(part: string): boolean {
  return !namesUsStateAfterCity(part) && mentionsForeign(part);
}

export function mentionsForeign(part: string): boolean {
  const lower = part.toLowerCase();
  const masked = lower.replace(/new mexico/g, "").replace(/\bindiana\b/g, "");
  return FOREIGN.some((f) => hasWord(masked, f));
}

function stateCodeOf(part: string): string | null {
  const abbr = /,\s*([A-Z]{2})(?:\b|$)/.exec(part);
  if (abbr?.[1] && US_STATES[abbr[1]]) return abbr[1];
  for (const [code, name] of Object.entries(US_STATES)) {
    if (hasWord(part, name)) return code;
  }
  return null;
}

function isUnknownMulti(part: string): boolean {
  return /^\d+\s+locations?$/i.test(part.trim()) || /^multiple locations?$/i.test(part.trim());
}

/** Words that say how or how widely a job is done, not where. */
const NOT_A_PLACE = /\b(united states( of america)?|usa|u\.s\.a?\.?|us|remote|anywhere|nationwide|hybrid|on[- ]?site|in[- ]?office|flexible|multiple|various|\d+|locations?|offices?|headquarters|hq)\b/gi;

/** Whether the location text names somewhere: "United States" and "2 Locations" do not. */
export function namesAPlace(text: string): boolean {
  return /\p{L}{2}/u.test(text.replace(NOT_A_PLACE, " "));
}

const COUNTRY_US = /^(us|usa|u\.s\.a?\.?|united states(?: of america)?)$/i;

/** Classify a posting's location text. Multiple places ("A; B | C") are scored by the best one. */
export function classifyLocation(input: LocationInput, prefs: LocationPrefs): LocationVerdict {
  const wanted = new Set(prefs.states.map((s) => s.toUpperCase()));
  const country = input.country?.trim() ?? "";
  const countryKnown = country.length > 0;
  const countryIsUs = countryKnown && COUNTRY_US.test(country);

  const parts = input.text.split(/[;|•·]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) parts.push("");

  let bestIndex = 0;
  let remote = input.remoteFlag === true;

  for (const part of parts) {
    if (hasWord(part, "remote") || hasWord(part, "anywhere")) remote = true;
    let tier: LocationTier = "OTHER";
    const foreign = isForeign(part) || (countryKnown && !countryIsUs && parts.length === 1);
    if (!foreign) {
      const state = stateCodeOf(part);
      const mentionsUs = /\b(united states|usa|u\.s\.)\b/i.test(part) || /\bUS\b/.test(part) || countryIsUs;
      const isRemotePart = hasWord(part, "remote") || input.remoteFlag === true;
      if (prefs.cities.some((c) => hasWord(part, c)) && (state === null || wanted.size === 0 || wanted.has(state))) {
        tier = "PREFERRED_CITY";
      } else if (state && wanted.has(state)) {
        tier = "PREFERRED_STATE";
      } else if (isRemotePart && (state === null || mentionsUs)) {
        tier = "REMOTE_US";
      } else if (state || mentionsUs || isUnknownMulti(part)) {
        tier = "US";
      } else if (isRemotePart) {
        tier = "REMOTE_US";
      }
    }
    const idx = LOCATION_TIERS.indexOf(tier);
    if (idx > bestIndex) bestIndex = idx;
  }
  return { tier: LOCATION_TIERS[bestIndex] ?? "OTHER", remote };
}
