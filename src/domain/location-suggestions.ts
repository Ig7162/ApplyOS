import { normalizeOptionText } from "./form-field-mapping";
import { findRegion, usStateCode } from "./regions";

/** What to type into a location autocomplete, and which of its suggestions is the saved place. Pure. */

export interface Place {
  city: string;
  region?: string;
}

/** Splits "City, Region" at the last comma; without one the whole text is the city. */
export function parsePlace(query: string): Place {
  const comma = query.lastIndexOf(",");
  if (comma < 0) return { city: query.trim() };
  return { city: query.slice(0, comma).trim(), region: query.slice(comma + 1).trim() || undefined };
}

/**
 * The searches to try, in order. US: "City, ST" (suggestion boxes often know only the code), then "City, State name",
 * then the city alone. Elsewhere one search: "City, Region".
 */
export function locationQueries({ city, region }: Place): string[] {
  if (!region) return [city];
  const full = `${city}, ${findRegion(region)?.name ?? region}`;
  const code = usStateCode(region);
  return code ? [`${city}, ${code}`, full, city] : [full];
}

const normalize = (text: string): string => normalizeOptionText(text.replace(/\./g, "")); // "D.C." is "DC"

export interface LocationHit {
  index: number;
  /** The normalized "city state" the suggestion starts with. */
  prefix: string;
}

/**
 * The suggestions that start with "City, State" (state name or code, whole words), one per distinct text: identical
 * suggestions are one choice, the first of them. More than one hit means the list is ambiguous.
 */
export function matchLocations(texts: readonly string[], place: Place): LocationHit[] {
  const region = place.region ? findRegion(place.region) : undefined;
  const states = place.region ? [region?.name, region?.code, place.region].filter((s): s is string => Boolean(s)) : [""];
  const prefixes = states.map((s) => normalize(`${place.city} ${s}`)).filter(Boolean);
  const seen = new Set<string>();
  return texts.flatMap((t, index) => {
    const text = normalize(t);
    const prefix = prefixes.find((p) => `${text} `.startsWith(`${p} `));
    if (prefix === undefined || seen.has(text)) return [];
    seen.add(text);
    return [{ index, prefix }];
  });
}
