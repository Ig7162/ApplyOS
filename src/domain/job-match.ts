import type { JobCriteria } from "@/db/types";
import { classifyLocation, mentionsForeign, namesAPlace, type LocationTier } from "./job-location";
import { extractTech, type JobSignals } from "./job-signals";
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

/* -------------------------------- fit score ------------------------------- */

/** What the fit score knows about the user. Built from the default profile and the saved search; never EEO data. */
export interface FitProfile {
  /** Months of work experience on the resume (overlapping jobs counted once). */
  readonly experienceMonths: number;
  readonly skills: readonly string[];
  readonly needsSponsorship: boolean;
  readonly willingToRelocate: boolean;
  /** "Open to any location" in the profile. */
  readonly openToAnyLocation?: boolean;
}

export interface FitPosting {
  readonly title: string;
  readonly location: string;
  readonly country: string | null;
  readonly remote: boolean | null;
  readonly minYears: number | null;
  /** Null when the posting text was never available. */
  readonly signals: JobSignals | null;
}

export interface FitReason {
  readonly text: string;
  readonly tone: "good" | "bad";
}

export interface FitResult {
  readonly score: number;
  /** Most important first, at most three. */
  readonly reasons: readonly FitReason[];
}

export const POOR_FIT_BELOW = 40;
export const NOT_IN_PLACES = "Not in your places";
/** The most a role outside the saved places can score: under every automatic threshold, or under auto-queue if the user would move. */
const ELSEWHERE_CAP = 55;
const ELSEWHERE_FLEXIBLE_CAP = 75;

const TOO_SENIOR = ["senior", "sr", "staff", "principal", "lead", "manager", "director", "head of", "architect", "ii", "iii", "iv", "level 2", "level 3"];
const ENTRY_TITLE = [...EARLY_CAREER, "university grad", "apprentice"];
const ENGINEERING = ["software", "developer", "engineer", "swe", "programmer", "full stack", "fullstack", "backend", "back end", "frontend", "front end", "salesforce"];

const LOCATION_REASON: Readonly<Record<LocationTier, string>> = {
  PREFERRED_CITY: "Preferred city",
  PREFERRED_STATE: "Preferred state",
  REMOTE_US: "Remote",
  US: "Outside your areas",
  OTHER: "Outside the US",
};

/**
 * Explainable 0-100 fit of one posting for one user. Unlike matchPosting (which decides what enters the list), this is
 * computed when the page is shown, so it follows profile and search edits at once. Free: no model call.
 */
export function scoreFit(posting: FitPosting, criteria: JobCriteria, profile: FitProfile): FitResult {
  const reasons: (FitReason & { weight: number })[] = [];
  let score = 50;
  let cap = 100;
  const add = (points: number, text?: string, weight = Math.abs(points)) => {
    score += points;
    if (text) reasons.push({ text, tone: points >= 0 ? "good" : "bad", weight });
  };
  const has = (words: readonly string[]) => words.some((w) => hasWord(posting.title, w));

  // "Member of Technical Staff" is an ordinary title, not a staff-level one.
  const senior = TOO_SENIOR.some((w) => hasWord(posting.title.replace(/member of (the )?technical staff/i, "engineer"), w));
  if (senior) {
    add(-45, "Senior-level title", 90);
    cap = Math.min(cap, 30);
  } else if (has(ENTRY_TITLE)) {
    add(20, "Early-career title");
  }
  if (has(ENGINEERING) || has(["member of technical staff"])) add(10, senior ? undefined : "Engineering title", 5);
  else add(-25, "Not an engineering title");
  if (has(["intern", "internship"])) add(-20, "Internship");

  const years = posting.minYears;
  if (years !== null && years >= 2 && profile.experienceMonths < years * 12) {
    add(years >= 3 ? -45 : -35, `Requires ${years}+ yrs`, 100);
    if (years >= 3) cap = Math.min(cap, 35);
  } else if (!senior && (posting.signals?.entryLevel === true || (years !== null && years <= 1))) {
    add(10, "Entry level", 12);
  }

  const { tier, remote } = classifyLocation(
    { text: posting.location, country: posting.country, remoteFlag: posting.remote },
    { cities: criteria.cities, states: criteria.states },
  );
  // Somewhere named that is none of the saved places and cannot be done from home.
  const elsewhere =
    (criteria.cities.length > 0 || criteria.states.length > 0) &&
    (tier === "US" || tier === "OTHER") &&
    !(remote && criteria.includeRemote) &&
    namesAPlace(posting.location);
  if (tier === "PREFERRED_CITY") add(15, LOCATION_REASON[tier], 14);
  else if (tier === "PREFERRED_STATE") add(12, LOCATION_REASON[tier], 11);
  else if (tier === "REMOTE_US") {
    if (criteria.includeRemote) add(10, LOCATION_REASON[tier]);
    else add(-10, "Remote (you excluded it)");
  } else if (elsewhere) {
    const abroad = tier === "OTHER" && mentionsForeign(posting.location);
    // Being willing to move does not mean to another country, unless the search itself goes beyond the US.
    const flexible = (profile.willingToRelocate || profile.openToAnyLocation === true) && !(abroad && criteria.usOnly);
    add(flexible ? -15 : abroad && criteria.usOnly ? -35 : -30, abroad ? LOCATION_REASON.OTHER : NOT_IN_PLACES, 90);
    cap = Math.min(cap, flexible ? ELSEWHERE_FLEXIBLE_CAP : ELSEWHERE_CAP);
  } else if (tier === "US") {
    if (!profile.willingToRelocate) add(-10, LOCATION_REASON[tier]);
  } else if (posting.location.trim()) {
    add(criteria.usOnly ? -30 : -5, LOCATION_REASON[tier]);
  }

  if (profile.needsSponsorship && posting.signals?.noSponsorship) {
    add(-50, "No visa sponsorship", 95);
    cap = Math.min(cap, 25);
  }

  const wanted = posting.signals?.tech ?? [];
  if (wanted.length > 0 && profile.skills.length > 0) {
    const mine = new Set(extractTech(profile.skills.join("\n")));
    const shared = wanted.filter((t) => mine.has(t));
    if (shared.length > 0) add(Math.min(15, shared.length * 4), `Skills: ${shared.slice(0, 3).join(", ")}`, 13);
    else if (wanted.length >= 3) add(-10, "No skill overlap");
  }

  return {
    score: Math.max(0, Math.min(cap, score)),
    reasons: reasons.sort((a, b) => b.weight - a.weight).slice(0, 3).map(({ text, tone }) => ({ text, tone })),
  };
}

/** Months covered by the resume's jobs; overlapping ones count once, an open end runs to `now`. */
export function experienceMonths(work: readonly { startDate: string; endDate: string | null }[], now: Date): number {
  const index = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
  const current = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const months = new Set<number>();
  for (const job of work) {
    const end = Math.min(current, job.endDate ? index(job.endDate) : current);
    for (let m = index(job.startDate); m <= end; m++) months.add(m);
  }
  return months.size;
}

/* ------------------------------ saved searches ---------------------------- */

/** The fit against whichever saved search suits it best: those that find it, else any. */
export function bestScoreFit(posting: FitPosting, searches: JobCriteria | readonly JobCriteria[], profile: FitProfile): FitResult {
  const list: readonly JobCriteria[] = Array.isArray(searches) ? searches : [searches as JobCriteria];
  const finds = list.filter((c) => matchPosting({ ...posting, postedAt: null }, c, new Date(0)).ok);
  return (finds.length > 0 ? finds : list).map((c) => scoreFit(posting, c, profile)).reduce((a, b) => (b.score > a.score ? b : a));
}

/** Names of the searches that find this posting. */
export function foundBy(posting: PostingForMatch, searches: readonly { name: string; criteria: JobCriteria }[], now: Date): string[] {
  return searches.filter((s) => matchPosting(posting, s.criteria, now).ok).map((s) => s.name);
}
