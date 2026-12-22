/**
 * One poll of one company board for the real-time feed: the ordinary fetchers, plus conditional request headers
 * (ETag / If-Modified-Since), the HTTP status needed for backoff, and a count of requests made.
 */
import type { WatchAts } from "@/domain/watch-url";
import { fetchJobSource, type FetchErrorCode, type FetcherDeps, type NormalizedPosting } from "./ats-fetchers";

export interface Validators {
  readonly etag: string | null;
  readonly lastModified: string | null;
}

export type BoardPoll = { readonly requests: number } & (
  | ({ readonly kind: "ok"; readonly postings: NormalizedPosting[]; readonly complete: boolean } & Validators)
  | { readonly kind: "not_modified" }
  | { readonly kind: "error"; readonly code: FetchErrorCode; readonly status: number | null; readonly retryAfterMs: number | null }
);

/** Retry-After is seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, now: Date): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now.getTime());
}

export async function pollBoard(ats: WatchAts, token: string, validators: Validators, deps: FetcherDeps): Promise<BoardPoll> {
  let requests = 0;
  const seen: { status: number | null; etag: string | null; lastModified: string | null; retryAfter: string | null } = {
    status: null, etag: null, lastModified: null, retryAfter: null,
  };
  const outcome = await fetchJobSource(ats, token, {
    ...deps,
    fetch: async (url, init) => {
      requests += 1;
      const headers = new Headers(init?.headers);
      if (validators.etag) headers.set("if-none-match", validators.etag);
      if (validators.lastModified) headers.set("if-modified-since", validators.lastModified);
      const res = await deps.fetch(url, { ...init, headers: Object.fromEntries(headers) });
      seen.status = res.status;
      seen.etag = res.headers.get("etag");
      seen.lastModified = res.headers.get("last-modified");
      seen.retryAfter = res.headers.get("retry-after");
      return res;
    },
  });
  if (seen.status === 304) return { kind: "not_modified", requests };
  if (outcome.ok) return { kind: "ok", requests, postings: outcome.postings, complete: outcome.complete, etag: seen.etag, lastModified: seen.lastModified };
  return { kind: "error", requests, code: outcome.code, status: seen.status, retryAfterMs: parseRetryAfter(seen.retryAfter, deps.now()) };
}
