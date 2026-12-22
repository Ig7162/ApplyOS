import { normalizeOptionText } from "@/domain/form-field-mapping";
import { findRegion } from "@/domain/regions";

export interface Place {
  city: string;
  region?: string;
}

/** What to type into Lever's location box: "City, State name". */
export function locationQuery(place: Place): string {
  if (!place.region) return place.city;
  return `${place.city}, ${findRegion(place.region)?.name ?? place.region}`;
}

/**
 * The suggestion that starts with "City, State" (state name or code, whole words). Without a saved region only an
 * unambiguous city is accepted. Null = leave it to the human.
 */
export function chooseLocation(texts: readonly string[], place: Place): number | null {
  const region = place.region ? findRegion(place.region) : undefined;
  const states = place.region ? [region?.name, region?.code, place.region].filter((s): s is string => Boolean(s)) : [""];
  const prefixes = states.map((s) => normalizeOptionText(`${place.city} ${s}`)).filter(Boolean);
  const hits = texts.flatMap((t, i) => (prefixes.some((p) => `${normalizeOptionText(t)} `.startsWith(`${p} `)) ? [i] : []));
  if (!place.region && hits.length > 1) return null;
  return hits[0] ?? null;
}
