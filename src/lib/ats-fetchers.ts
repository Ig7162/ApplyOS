import { z } from "zod";
import { extractMinYears } from "@/domain/job-experience";
import { extractJobSignals, type JobSignals } from "@/domain/job-signals";
import { htmlToText } from "@/domain/job-text";
import { normalizeJobUrl } from "@/domain/job-url";
import { parseWorkdaySlug } from "@/domain/job-sources";
import type { JobSourceAts } from "@/db/schema";

/**
 * Readers for the public job-list endpoints that Greenhouse, Lever, Ashby and Workday publish for their own careers
 * pages. Every host is fixed in code; the only variable is a slug validated before it gets here. Responses are size
 * and time limited, redirects are refused, and every item is validated individually so one odd posting does not lose
 * the rest. Nothing here logs response bodies.
 */

export interface NormalizedPosting {
  readonly externalId: string;
  readonly title: string;
  readonly location: string;
  readonly country: string | null;
  readonly remote: boolean | null;
  readonly url: string;
  readonly urlNormalized: string;
  readonly postedAt: Date | null;
  /** The board's "last updated" time (Greenhouse only). */
  readonly atsUpdatedAt?: Date | null;
  readonly minYears: number | null;
  /** Facts read from the posting text for the fit score; null or absent when there was no text. */
  readonly signals?: JobSignals | null;
}

export type FetchErrorCode = "NOT_FOUND" | "HTTP_ERROR" | "RATE_LIMITED" | "TOO_LARGE" | "TIMEOUT" | "NETWORK" | "BAD_RESPONSE" | "BAD_SLUG";

export type FetchOutcome =
  | {
      readonly ok: true;
      readonly postings: NormalizedPosting[];
      /** True when the list is the whole board, so postings that vanish can be marked closed. */
      readonly complete: boolean;
    }
  | { readonly ok: false; readonly code: FetchErrorCode };

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface FetcherDeps {
  readonly fetch: FetchLike;
  readonly now: () => Date;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
  /** Pause between requests to the same host (Workday pages). */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly gapMs?: number;
}

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const JSON_HEADERS = { accept: "application/json", "user-agent": "ApplyOS-job-discovery" } as const;

class FetchFailure extends Error {
  constructor(readonly code: FetchErrorCode) {
    super(code);
  }
}

export async function readLimited(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new FetchFailure("TOO_LARGE");
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new FetchFailure("TOO_LARGE");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function getJson(url: string, deps: FetcherDeps, init: RequestInit = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await deps.fetch(url, {
      ...init,
      redirect: "error",
      headers: { ...JSON_HEADERS, ...(init.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    throw new FetchFailure(name === "TimeoutError" || name === "AbortError" ? "TIMEOUT" : "NETWORK");
  }
  if (res.status === 404) throw new FetchFailure("NOT_FOUND");
  if (res.status === 429) throw new FetchFailure("RATE_LIMITED");
  if (!res.ok) throw new FetchFailure("HTTP_ERROR");
  const text = await readLimited(res, deps.maxBytes ?? DEFAULT_MAX_BYTES);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new FetchFailure("BAD_RESPONSE");
  }
}

function toDate(value: unknown): Date | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "string" && value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/** Keep only links that are ordinary public https/http pages (same rule as user-submitted job URLs). */
function cleanUrl(raw: string): { url: string; normalized: string } | null {
  const r = normalizeJobUrl(raw);
  return r.ok ? { url: r.url, normalized: r.normalized } : null;
}

function finish(
  items: ReadonlyArray<{ id: string; title: string; location: string; country: string | null; remote: boolean | null; url: string; postedAt: Date | null; atsUpdatedAt?: Date | null; text: string }>,
): NormalizedPosting[] {
  const out: NormalizedPosting[] = [];
  const seen = new Set<string>();
  for (const i of items) {
    if (!i.id || !i.title.trim() || seen.has(i.id)) continue;
    const u = cleanUrl(i.url);
    if (!u) continue;
    seen.add(i.id);
    out.push({
      externalId: i.id,
      title: i.title.trim().slice(0, 300),
      location: i.location.trim().slice(0, 300),
      country: i.country,
      remote: i.remote,
      url: u.url,
      urlNormalized: u.normalized,
      postedAt: i.postedAt,
      atsUpdatedAt: i.atsUpdatedAt ?? null,
      minYears: i.text ? extractMinYears(i.text) : null,
      signals: i.text ? extractJobSignals(i.text) : null,
    });
  }
  return out;
}

/* ------------------------------- Greenhouse ------------------------------- */

const ghEnvelope = z.object({ jobs: z.array(z.unknown()) });
const ghJob = z.object({
  id: z.union([z.number(), z.string()]),
  title: z.string(),
  absolute_url: z.string(),
  updated_at: z.string().nullish(),
  first_published: z.string().nullish(),
  location: z.object({ name: z.string().nullish() }).nullish(),
  content: z.string().nullish(),
});

export async function fetchGreenhouse(slug: string, deps: FetcherDeps): Promise<FetchOutcome> {
  const body = ghEnvelope.safeParse(await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`, deps));
  if (!body.success) throw new FetchFailure("BAD_RESPONSE");
  const items = body.data.jobs.flatMap((raw) => {
    const j = ghJob.safeParse(raw);
    if (!j.success) return [];
    const name = j.data.location?.name ?? "";
    return [{
      id: String(j.data.id), title: j.data.title, location: name, country: null,
      remote: /\bremote\b/i.test(name) ? true : null, url: j.data.absolute_url, postedAt: toDate(j.data.first_published) ?? toDate(j.data.updated_at),
      atsUpdatedAt: toDate(j.data.updated_at),
      text: j.data.content ? htmlToText(j.data.content) : "",
    }];
  });
  return { ok: true, postings: finish(items), complete: true };
}

/* --------------------------------- Lever ---------------------------------- */

const leverJob = z.object({
  id: z.string(),
  text: z.string(),
  hostedUrl: z.string(),
  createdAt: z.number().nullish(),
  country: z.string().nullish(),
  workplaceType: z.string().nullish(),
  categories: z.object({ location: z.string().nullish(), allLocations: z.array(z.string()).nullish() }).nullish(),
  descriptionPlain: z.string().nullish(),
  additionalPlain: z.string().nullish(),
  lists: z.array(z.object({ content: z.string().nullish() })).nullish(),
});

async function fetchLeverFrom(base: string, slug: string, deps: FetcherDeps): Promise<FetchOutcome> {
  const body = await getJson(`${base}/v0/postings/${encodeURIComponent(slug)}?mode=json`, deps);
  if (!Array.isArray(body)) throw new FetchFailure("BAD_RESPONSE");
  const items = body.flatMap((raw: unknown) => {
    const j = leverJob.safeParse(raw);
    if (!j.success) return [];
    const locs = j.data.categories?.allLocations?.length ? j.data.categories.allLocations.join("; ") : (j.data.categories?.location ?? "");
    const text = [j.data.descriptionPlain ?? "", ...(j.data.lists ?? []).map((l) => htmlToText(l.content ?? "")), j.data.additionalPlain ?? ""].join("\n");
    return [{
      id: j.data.id, title: j.data.text, location: locs, country: j.data.country ?? null,
      remote: j.data.workplaceType ? j.data.workplaceType.toLowerCase() === "remote" : null,
      url: j.data.hostedUrl, postedAt: toDate(j.data.createdAt), text,
    }];
  });
  return { ok: true, postings: finish(items), complete: true };
}

export async function fetchLever(slug: string, deps: FetcherDeps): Promise<FetchOutcome> {
  try {
    return await fetchLeverFrom("https://api.lever.co", slug, deps);
  } catch (err) {
    if (err instanceof FetchFailure && err.code === "NOT_FOUND") return fetchLeverFrom("https://api.eu.lever.co", slug, deps);
    throw err;
  }
}

/* --------------------------------- Ashby ---------------------------------- */

const ashbyJob = z.object({
  id: z.string(),
  title: z.string(),
  location: z.string().nullish(),
  isRemote: z.boolean().nullish(),
  isListed: z.boolean().nullish(),
  jobUrl: z.string(),
  publishedAt: z.string().nullish(),
  descriptionPlain: z.string().nullish(),
  secondaryLocations: z.array(z.object({ location: z.string().nullish() })).nullish(),
  address: z.object({ postalAddress: z.object({ addressCountry: z.string().nullish() }).nullish() }).nullish(),
});

export async function fetchAshby(slug: string, deps: FetcherDeps): Promise<FetchOutcome> {
  const body = z.object({ jobs: z.array(z.unknown()) }).safeParse(
    await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`, deps),
  );
  if (!body.success) throw new FetchFailure("BAD_RESPONSE");
  const items = body.data.jobs.flatMap((raw) => {
    const j = ashbyJob.safeParse(raw);
    if (!j.success || j.data.isListed === false) return [];
    const locs = [j.data.location ?? "", ...(j.data.secondaryLocations ?? []).map((s) => s.location ?? "")].filter(Boolean).join("; ");
    return [{
      id: j.data.id, title: j.data.title, location: locs, country: j.data.address?.postalAddress?.addressCountry ?? null,
      remote: j.data.isRemote ?? null, url: j.data.jobUrl, postedAt: toDate(j.data.publishedAt), text: j.data.descriptionPlain ?? "",
    }];
  });
  return { ok: true, postings: finish(items), complete: true };
}

/* -------------------------------- Workday --------------------------------- */

/** Search terms sent to Workday's own search box; its list has no descriptions, so years of experience stay unknown. */
export const WORKDAY_SEARCH_TERMS = ["software engineer", "developer", "new grad", "junior"] as const;
const WORKDAY_PAGE = 20;
const WORKDAY_MAX_PAGES = 5;

const workdayPage = z.object({
  jobPostings: z.array(z.unknown()).optional(),
});
const workdayJob = z.object({
  title: z.string(),
  externalPath: z.string(),
  locationsText: z.string().nullish(),
  postedOn: z.string().nullish(),
  bulletFields: z.array(z.string()).nullish(),
});

/** "Posted Today", "Posted Yesterday", "Posted 3 Days Ago", "Posted 30+ Days Ago". */
export function parseWorkdayPostedOn(text: string | null | undefined, now: Date): Date | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  const day = 24 * 60 * 60_000;
  if (lower.includes("today")) return now;
  if (lower.includes("yesterday")) return new Date(now.getTime() - day);
  const m = /(\d+)\+?\s*days?\s*ago/.exec(lower);
  return m?.[1] ? new Date(now.getTime() - Number.parseInt(m[1], 10) * day) : null;
}

export async function fetchWorkday(slug: string, deps: FetcherDeps): Promise<FetchOutcome> {
  const ref = parseWorkdaySlug(slug);
  if (!ref) return { ok: false, code: "BAD_SLUG" };
  const host = `${ref.tenant}.wd${ref.wd}.myworkdayjobs.com`;
  const endpoint = `https://${host}/wday/cxs/${ref.tenant}/${ref.site}/jobs`;
  const sleep = deps.sleep ?? (async () => undefined);
  const now = deps.now();
  const found = new Map<string, { id: string; title: string; location: string; country: null; remote: null; url: string; postedAt: Date | null; text: string }>();

  for (const term of WORKDAY_SEARCH_TERMS) {
    for (let page = 0; page < WORKDAY_MAX_PAGES; page++) {
      const body = workdayPage.safeParse(
        await getJson(endpoint, deps, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ appliedFacets: {}, limit: WORKDAY_PAGE, offset: page * WORKDAY_PAGE, searchText: term }),
        }),
      );
      if (!body.success) throw new FetchFailure("BAD_RESPONSE");
      const rows = body.data.jobPostings ?? [];
      for (const raw of rows) {
        const j = workdayJob.safeParse(raw);
        if (!j.success || !j.data.externalPath.startsWith("/")) continue;
        found.set(j.data.externalPath, {
          id: j.data.externalPath, title: j.data.title, location: j.data.locationsText ?? "", country: null, remote: null,
          url: `https://${host}/en-US/${ref.site}${j.data.externalPath}`, postedAt: parseWorkdayPostedOn(j.data.postedOn, now), text: "",
        });
      }
      if (rows.length < WORKDAY_PAGE) break;
      await sleep(deps.gapMs ?? 0);
    }
    await sleep(deps.gapMs ?? 0);
  }
  // Searches only return what matched, so a missing posting does not mean it closed.
  return { ok: true, postings: finish([...found.values()]), complete: false };
}

/* ------------------------------- Dispatcher -------------------------------- */

export async function fetchJobSource(ats: JobSourceAts, slug: string, deps: FetcherDeps): Promise<FetchOutcome> {
  try {
    switch (ats) {
      case "GREENHOUSE": return await fetchGreenhouse(slug, deps);
      case "LEVER": return await fetchLever(slug, deps);
      case "ASHBY": return await fetchAshby(slug, deps);
      case "WORKDAY": return await fetchWorkday(slug, deps);
      // A list of many companies, not a company board: read by the simplify-feed processor.
      case "SIMPLIFY":
      case "GITHUB":
      case "THEIRSTACK": return { ok: false, code: "BAD_SLUG" };
    }
  } catch (err) {
    if (err instanceof FetchFailure) return { ok: false, code: err.code };
    return { ok: false, code: "NETWORK" };
  }
}
