/**
 * The one place the public GitHub job lists are downloaded from. Fixed host, https, no redirects, time and size limited,
 * conditional (ETag). The body is never logged.
 */
import { parseRetryAfter } from "./feed-fetch";
import { readLimited, type FetchLike } from "./ats-fetchers";

export const SIMPLIFY_LIST_URL = "https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/README.md";
const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

export type SimplifyFetch =
  | { kind: "ok"; text: string; etag: string | null }
  | { kind: "not_modified" }
  | { kind: "error"; code: string; status: number | null; retryAfterMs: number | null };

export interface SimplifyFetchOptions {
  readonly fetch: FetchLike;
  readonly now: Date;
  readonly etag?: string | null;
  /** Optional read-only token; only raises the rate limit. Never log it. */
  readonly token?: string;
}

export function fetchSimplifyList(options: SimplifyFetchOptions): Promise<SimplifyFetch> {
  return fetchJobList(SIMPLIFY_LIST_URL, options);
}

/** `url` is always one of the fixed list addresses, never anything a user or a list supplied. */
export async function fetchJobList(url: string, { fetch, now, etag, token }: SimplifyFetchOptions): Promise<SimplifyFetch> {
  const headers: Record<string, string> = { "user-agent": "ApplyOS-job-discovery" };
  if (etag) headers["if-none-match"] = etag;
  if (token) headers.authorization = `Bearer ${token}`;
  try {
    const res = await fetch(url, { redirect: "error", headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 304) return { kind: "not_modified" };
    if (!res.ok) {
      const reset = Number(res.headers.get("x-ratelimit-reset") ?? "0") * 1000 - now.getTime();
      const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"), now) ?? (reset > 0 ? reset : null);
      const limited = res.status === 403 || res.status === 429;
      return { kind: "error", code: limited ? "RATE_LIMITED" : res.status === 404 ? "NOT_FOUND" : "HTTP_ERROR", status: res.status, retryAfterMs };
    }
    return { kind: "ok", text: await readLimited(res, MAX_BYTES), etag: res.headers.get("etag") };
  } catch (err) {
    const code = err instanceof Error && (err.message === "TOO_LARGE" || err.name === "TimeoutError") ? (err.message === "TOO_LARGE" ? "TOO_LARGE" : "TIMEOUT") : "NETWORK";
    return { kind: "error", code, status: null, retryAfterMs: null };
  }
}
