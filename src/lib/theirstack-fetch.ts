/**
 * The one place TheirStack is called. Fixed host, https, no redirects, time and size limited. The key travels only in
 * the Authorization header; neither it nor any response body is ever logged.
 */
import { z } from "zod";
import { readLimited, type FetchLike } from "./ats-fetchers";
import { parseRetryAfter } from "./feed-fetch";

export const THEIRSTACK_URL = "https://api.theirstack.com/v1/jobs/search";
const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const answerSchema = z.object({ data: z.array(z.unknown()).max(500) });

export type TheirStackAnswer =
  | { kind: "ok"; items: unknown[] }
  /** `mayHaveCharged` is true when the jobs could have been billed although nothing usable arrived. */
  | { kind: "error"; code: string; retryAfterMs: number | null; mayHaveCharged: boolean };

const CODES: Readonly<Record<number, string>> = { 401: "UNAUTHORIZED", 402: "OUT_OF_CREDITS", 403: "UNAUTHORIZED", 422: "BAD_REQUEST", 429: "RATE_LIMITED" };

export async function searchTheirStack(opts: { fetch: FetchLike; key: string; body: unknown; now: Date }): Promise<TheirStackAnswer> {
  try {
    const res = await opts.fetch(THEIRSTACK_URL, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${opts.key}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(opts.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const reset = Number(res.headers.get("ratelimit-reset")?.split(",")[0]);
      const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"), opts.now) ?? (res.status === 429 && reset > 0 ? reset * 1000 : null);
      return { kind: "error", code: CODES[res.status] ?? "HTTP_ERROR", retryAfterMs, mayHaveCharged: false };
    }
    const parsed = answerSchema.safeParse(JSON.parse(await readLimited(res, MAX_BYTES)));
    return parsed.success ? { kind: "ok", items: parsed.data.data } : { kind: "error", code: "BAD_RESPONSE", retryAfterMs: null, mayHaveCharged: true };
  } catch (err) {
    const name = err instanceof Error ? (err.message === "TOO_LARGE" ? "TOO_LARGE" : err.name) : "";
    const code = name === "TOO_LARGE" ? "TOO_LARGE" : name === "TimeoutError" ? "TIMEOUT" : name === "SyntaxError" ? "BAD_RESPONSE" : "NETWORK";
    return { kind: "error", code, retryAfterMs: null, mayHaveCharged: true };
  }
}
