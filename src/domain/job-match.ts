import type { JobCriteria } from "@/db/types";
import { classifyLocation, type LocationTier } from "./job-location";
import { hasWord } from "./job-text";

export interface PostingForMatch {
  readonly title: string;
  readonly location: string;
  readonly country: string | null;
  readonly remote: boolean | null;
  /** Highest years-of-experience requirement found in the posting text; null = none found or text unavailable. */
  readonly minYears: number | null;
  readonly postedAt: Date | null;
}

export type MatchRejection = "TITLE" | "EXCLUDED" | "YEARS" | "LOCATION";

export type MatchResult =
  | { readonly ok: true; readonly score: number; readonly tier: LocationTier }
  | { readonly ok: false; readonly reason: MatchRejection };

const EARLY_CAREER = ["new grad", "new graduate", "graduate", "entry level", "entry-level", "junior", "jr", "associate", "early career", "university", "engineer i", "developer i", "swe i"];

const TIER_POINTS: Readonly<Record<LocationTier, number>> = { PREFERRED_CITY: 40, PREFERRED_STATE: 30, REMOTE_US: 25, US: 10, OTHER: 0 };
const DAY_MS = 24 * 60 * 60_000;

/** Rule-based fit check and ranking. Free: no model call. Returns why a posting was rejected, for tests and debugging. */
export function matchPosting(posting: PostingForMatch, criteria: JobCriteria, now: Date): MatchResult {
  const title = posting.title;
  if (!criteria.titleKeywords.some((k) => hasWord(title, k))) return { ok: false, reason: "TITLE" };
  if (criteria.requireAnyOf.length > 0 && !criteria.requireAnyOf.some((k) => hasWord(title, k))) return { ok: false, reason: "TITLE" };
  if (criteria.excludeWords.some((w) => hasWord(title, w))) return { ok: false, reason: "EXCLUDED" };
  if (posting.minYears !== null && posting.minYears > criteria.maxYears) return { ok: false, reason: "YEARS" };

  const loc = classifyLocation(
    { text: posting.location, country: posting.country, remoteFlag: posting.remote },
    { cities: criteria.cities, states: criteria.states },
  );
  if (criteria.usOnly && loc.tier === "OTHER") return { ok: false, reason: "LOCATION" };
  if (!criteria.includeRemote && loc.tier === "REMOTE_US") return { ok: false, reason: "LOCATION" };

  let score = 30 + TIER_POINTS[loc.tier];
  if (EARLY_CAREER.some((k) => hasWord(title, k))) score += 15;
  if (posting.minYears === null || posting.minYears <= 1) score += 5;
  if (posting.postedAt && now.getTime() - posting.postedAt.getTime() <= 14 * DAY_MS) score += 5;
  return { ok: true, score: Math.min(100, score), tier: loc.tier };
}
