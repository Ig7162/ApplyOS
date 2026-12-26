import { z } from "zod";
import type { ChatMessage } from "@/domain/ai-answer";
import type { Clock } from "./pacer";
import { extraParams, type ProviderConfig } from "./providers";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** A message with a picture (eyes/): only for a provider that takes images. */
export interface VisionMessage {
  role: "user";
  content: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
}

export type ChatErrorCode = "RATE_LIMITED" | "SERVER_ERROR" | "TIMEOUT" | "NETWORK" | "HTTP_ERROR" | "BAD_RESPONSE" | "CAP";
export type ChatResult = { ok: true; text: string } | { ok: false; code: ChatErrorCode };

export const AI_TIMEOUT_MS = 30_000;
export const AI_MAX_RETRIES = 2;
/** A longer Retry-After means a spent quota: give up on this provider and let the next one try. */
export const MAX_RETRY_AFTER_MS = 30_000;
const MAX_RESPONSE_CHARS = 200_000;

export interface ChatDeps {
  fetch: FetchLike;
  clock: Clock;
  timeoutMs?: number;
  /** Defaults to AI_MAX_RETRIES. 0 = hand over to the next provider at once. */
  maxRetries?: number;
  /** Longest Retry-After worth waiting for; defaults to MAX_RETRY_AFTER_MS. */
  maxRetryAfterMs?: number;
  /** Called before every HTTP request (pacing and caps). False = no more requests. */
  beforeRequest(): Promise<boolean>;
}

const completionSchema = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().min(1) }) })).min(1) });

/** Seconds or an HTTP date; null when absent or unreadable. */
export function retryAfterMs(header: string | null, nowMs: number): number | null {
  if (header === null || header.trim() === "") return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - nowMs);
}

/** One provider, OpenAI-compatible Chat Completions. Never throws except on the run's own abort; never logs. */
export async function chatCompletion(
  provider: ProviderConfig,
  request: { messages: ReadonlyArray<ChatMessage | VisionMessage>; maxTokens: number },
  signal: AbortSignal,
  deps: ChatDeps,
): Promise<ChatResult> {
  let extras = extraParams(provider);
  let retries = 0;
  for (;;) {
    signal.throwIfAborted();
    if (!(await deps.beforeRequest())) return { ok: false, code: "CAP" };
    const timeout = AbortSignal.timeout(deps.timeoutMs ?? AI_TIMEOUT_MS);
    let status: number;
    let retryAfter: string | null;
    let body: string;
    try {
      const res = await deps.fetch(`${provider.baseUrl}/chat/completions`, {
        method: "POST",
        redirect: "error", // a redirect must never carry the key or the profile elsewhere
        signal: AbortSignal.any([signal, timeout]),
        headers: { "content-type": "application/json", ...(provider.apiKey ? { authorization: `Bearer ${provider.apiKey}` } : {}) },
        body: JSON.stringify({
          model: provider.model,
          messages: request.messages,
          temperature: 0.2,
          ...(provider.name === "groq" ? { max_completion_tokens: request.maxTokens } : { max_tokens: request.maxTokens }),
          ...extras,
        }),
      });
      status = res.status;
      retryAfter = res.headers.get("retry-after");
      body = await res.text();
    } catch {
      signal.throwIfAborted();
      // The error itself is dropped: it can quote the request.
      return { ok: false, code: timeout.aborted ? "TIMEOUT" : "NETWORK" };
    }
    if (status === 429 || status >= 500) {
      const code: ChatErrorCode = status === 429 ? "RATE_LIMITED" : "SERVER_ERROR";
      if (retries >= (deps.maxRetries ?? AI_MAX_RETRIES)) return { ok: false, code };
      const wait = retryAfterMs(retryAfter, deps.clock.now()) ?? 1000 * 2 ** retries;
      if (wait > (deps.maxRetryAfterMs ?? MAX_RETRY_AFTER_MS)) return { ok: false, code };
      retries += 1;
      await deps.clock.sleep(wait, signal);
      continue;
    }
    if (status === 400 && Object.keys(extras).length > 0) {
      extras = {};
      continue;
    }
    if (status < 200 || status >= 300) return { ok: false, code: "HTTP_ERROR" };
    if (body.length > MAX_RESPONSE_CHARS) return { ok: false, code: "BAD_RESPONSE" };
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return { ok: false, code: "BAD_RESPONSE" };
    }
    const parsed = completionSchema.safeParse(json);
    const content = parsed.success ? parsed.data.choices[0]?.message.content : undefined;
    return content === undefined ? { ok: false, code: "BAD_RESPONSE" } : { ok: true, text: content };
  }
}
