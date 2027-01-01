/**
 * TheirStack job search (POST /v1/jobs/search): what is asked for, and what is kept of the answer. Pure.
 * One credit is charged for every job returned, so everything that can be filtered there is. Only the employer's or
 * applicant tracking system's own link (`final_url`) is ever read; `url` and `source_url` point at job sites.
 */
import { z } from "zod";
import type { JobCriteria } from "@/db/types";
import { extractMinYears } from "./job-experience";
import { isBlockedSite } from "./job-posting";
import { extractJobSignals, type JobSignals } from "./job-signals";
import { REGIONS } from "./regions";
import { canonicalJobLink } from "./simplify-feed";

/** TheirStack location ids are GeoNames ids. Only the ones checked; other states are matched by name. */
const STATE_IDS: Readonly<Record<string, number>> = { NC: 4482348 };
/** Older than this and it is no longer early to apply. */
const POSTED_MAX_AGE_DAYS = 3;

export interface SearchBody {
  job_country_code_or: string[];
  job_title_or: string[];
  job_title_not: string[];
  job_title_pattern_and?: string[];
  job_description_pattern_not?: string[];
  job_seniority_or: string[];
  job_location_or?: { id: number }[];
  job_location_pattern_or?: string[];
  workplace_types_or?: string[];
  property_exists_and: string[];
  posted_at_max_age_days: number;
}

export interface SearchQuery {
  /** Names the cursor. */
  kind: "local" | "remote" | "all";
  body: SearchBody;
}

const regexEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A comma in a value is refused by the API. */
const plain = (words: readonly string[]) => [...new Set(words.map((w) => w.replaceAll(",", " ").replace(/\s+/g, " ").trim().toLowerCase()).filter(Boolean))];

/** "(3..19) years ... experience": only beside "experience", so "founded 15 years ago" stays. */
function tooManyYears(maxYears: number): string[] | undefined {
  const floor = Math.max(3, maxYears + 2);
  if (floor > 9) return undefined;
  return [`(?i)\\b(?:[${floor}-9]|1[0-9])\\s*\\+?\\s*(?:years|yrs)(?:\\s+of)?(?:\\s+[a-z/-]+){0,3}?\\s+experience`];
}

/** One search for the saved places and one for remote: the API cannot ask for "either". */
export function planQueries(searches: readonly JobCriteria[]): SearchQuery[] {
  if (searches.length === 0) return [];
  const titles = plain(searches.flatMap((c) => c.titleKeywords));
  if (titles.length === 0) return [];
  // A title is only excluded when every user excludes it; one user without a second list switches that filter off.
  const [first, ...others] = searches.map((c) => plain(c.excludeWords));
  const excluded = (first ?? []).filter((w) => others.every((o) => o.includes(w)));
  const required = searches.every((c) => c.requireAnyOf.length > 0) ? plain(searches.flatMap((c) => c.requireAnyOf)) : [];
  const years = tooManyYears(Math.max(...searches.map((c) => c.maxYears)));
  const base: SearchBody = {
    job_country_code_or: ["US"],
    job_title_or: titles,
    job_title_not: plain([...excluded, "intern", "internship"]),
    ...(required.length ? { job_title_pattern_and: [`(?<![a-z0-9+#])(?:${required.map(regexEscape).join("|")})(?![a-z0-9+#])`] } : {}),
    ...(years ? { job_description_pattern_not: years } : {}),
    // Seniority is read from the title: a plain "Software Engineer" counts as mid level.
    job_seniority_or: ["junior", "mid_level"],
    property_exists_and: ["final_url"],
    posted_at_max_age_days: POSTED_MAX_AGE_DAYS,
  };

  const states = [...new Set(searches.flatMap((c) => c.states))];
  const remote = searches.some((c) => c.includeRemote);
  // Somebody who named no state takes any place, which covers everyone else's.
  if (searches.some((c) => c.states.length === 0)) return [{ kind: "all", body: base }];

  const ids = states.map((s) => STATE_IDS[s]);
  const where = ids.every((id) => id !== undefined)
    ? { job_location_or: ids.map((id) => ({ id: id as number })) }
    : {
        job_location_pattern_or: states.flatMap((code) => {
          const name = REGIONS.find((r) => r.code === code)?.name.toLowerCase();
          return [...(name ? [name] : []), `,\\s*${regexEscape(code.toLowerCase())}\\b`];
        }),
      };
  const local: SearchQuery = { kind: "local", body: { ...base, ...where } };
  return remote ? [local, { kind: "remote", body: { ...base, workplace_types_or: ["remote"] } }] : [local];
}

export function buildRequest(query: SearchQuery, opts: { since: Date; excludeIds: readonly number[]; limit: number }) {
  return {
    ...query.body,
    discovered_at_gte: opts.since.toISOString().replace(/\.\d{3}Z$/, "Z"),
    ...(opts.excludeIds.length ? { job_id_not: [...opts.excludeIds] } : {}),
    // Newest first: when the day's allowance cannot buy everything, it buys the freshest.
    order_by: [{ field: "discovered_at", desc: true }],
    include_total_results: false,
    page: 0,
    limit: opts.limit,
  };
}

const AGGREGATORS = [
  "ziprecruiter", "glassdoor", "monster", "dice", "careerbuilder", "simplyhired", "jooble", "adzuna", "lensa", "jobright", "jobgether", "whatjobs",
  "jobleads", "jobs2careers", "neuvoo", "bebee", "learn4good", "snagajob", "flexjobs", "theladders", "remoteok", "weworkremotely", "wellfound",
  "workatastartup", "joinhandshake", "theirstack", "levels", "builtin", "himalayas",
];
const AGGREGATOR_DOMAINS = ["simplify.jobs", "talent.com", "angel.co", "otta.com", "welcometothejungle.com", "google.com", "ycombinator.com", "facebook.com", "x.com", "twitter.com", "reddit.com"];

/** A job site that lists other companies' roles: never stored and never opened. */
export function isAggregatorHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.+$/, "");
  if (isBlockedSite(name)) return true;
  if (AGGREGATOR_DOMAINS.some((d) => name === d || name.endsWith(`.${d}`))) return true;
  // The label before the ending: "glassdoor.co.uk", "www.dice.com", "builtinnyc.com".
  const labels = name.split(".");
  const at = labels.length > 2 && (labels[labels.length - 2]?.length ?? 0) <= 3 ? labels.length - 3 : labels.length - 2;
  const site = labels[at] ?? "";
  return AGGREGATORS.includes(site) || site.startsWith("builtin");
}

const text = (max: number) => z.string().trim().max(max).nullish();
const jobSchema = z.object({
  id: z.number().int().nonnegative(),
  job_title: z.string().trim().min(1).max(300),
  final_url: z.string().min(1).max(2000),
  company: text(200),
  company_object: z.object({ name: text(200) }).nullish(),
  short_location: text(500),
  long_location: text(500),
  location: text(500),
  locations: z.array(z.object({ display_name: text(300), country_code: text(2) })).max(200).nullish(),
  country_code: text(2),
  remote: z.boolean().nullish(),
  date_posted: text(40),
  closed_at: text(40),
  description: z.string().nullish(),
});

export interface TheirStackRow {
  id: number;
  company: string;
  title: string;
  location: string;
  country: string | null;
  remote: boolean | null;
  url: string;
  urlNormalized: string;
  postedAt: Date | null;
  minYears: number | null;
  signals: JobSignals;
}

/** A time without a zone is UTC. */
export function parseTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  const at = new Date(/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(value) ? `${value}Z` : value);
  return Number.isNaN(at.getTime()) ? null : at;
}

const rawId = z.object({ id: z.number().int().nonnegative() });
/** What was paid for, even when the row is not usable. */
export function jobId(raw: unknown): number | null {
  return rawId.safeParse(raw).data?.id ?? null;
}

export function parseJob(raw: unknown): TheirStackRow | null {
  const parsed = jobSchema.safeParse(raw);
  if (!parsed.success || parsed.data.closed_at) return null;
  const j = parsed.data;
  const link = canonicalJobLink(j.final_url);
  if (!link || isAggregatorHost(new URL(link.url).hostname)) return null;
  const company = j.company_object?.name || j.company;
  if (!company) return null;
  const listed = (j.locations ?? []).map((l) => l.display_name).filter(Boolean).join("; ");
  const description = (j.description ?? "").slice(0, 100_000);
  return {
    id: j.id,
    company,
    title: j.job_title,
    location: (j.short_location || listed || j.long_location || j.location || "").slice(0, 500),
    country: j.country_code || j.locations?.[0]?.country_code || null,
    remote: j.remote ?? null,
    ...link,
    postedAt: parseTime(j.date_posted),
    minYears: description ? extractMinYears(description) : null,
    signals: extractJobSignals(description),
  };
}

export const usageMonth = (now: Date): string => now.toISOString().slice(0, 7);
export const usageDay = (now: Date): string => now.toISOString().slice(0, 10);

/** Until this UTC hour each search keeps its share of the day; after it, whatever is left goes to whoever finds jobs. */
export const SHARE_RELEASE_HOUR_UTC = 20;

/** The most one of `searches` searches may have taken of the day's allowance by now. */
export function searchShare(dailyCap: number, searches: number, now: Date): number {
  return now.getUTCHours() >= SHARE_RELEASE_HOUR_UTC ? dailyCap : Math.ceil(dailyCap / Math.max(1, searches));
}

const PROBLEMS: Readonly<Record<string, string>> = {
  UNAUTHORIZED: "TheirStack refused the key",
  OUT_OF_CREDITS: "the TheirStack account is out of credits",
  RATE_LIMITED: "TheirStack asked to slow down",
};

/** One line for the Jobs page. */
export function theirStackLine(s: { enabled: boolean; used: number; cap: number; usedToday: number; dailyCap: number; errorCode: string | null }): string {
  if (!s.enabled) return "Off. It needs a key on the server.";
  const used = `${s.used} of ${s.cap} credits used this month, ${s.usedToday} of ${s.dailyCap} today.`;
  if (s.used >= s.cap) return `Paused until next month. ${used}`;
  if (s.usedToday >= s.dailyCap) return `Paused until midnight UTC. ${used}`;
  const problem = s.errorCode ? `Last read failed: ${PROBLEMS[s.errorCode] ?? "it could not be read"}. ` : "";
  return `On. ${problem}${used}`;
}
