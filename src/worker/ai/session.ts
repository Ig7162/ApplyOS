import type { AiContext, ChatMessage, KnownFacts } from "@/domain/ai-answer";
import { estimateTokens } from "@/domain/ai-pacing";
import { consumeDailyAiCall, type AiUse } from "@/lib/ai-quota";
import type { CounterRedis } from "@/lib/generation-quota";
import { chatCompletion, type ChatErrorCode, type FetchLike, type VisionMessage } from "./client";
import { Pacer, type Clock } from "./pacer";
import { providersFor, type AiTask, type ProviderEnv, type ProviderName } from "./providers";

export type AskResult = { ok: true; text: string; provider: ProviderName } | { ok: false; code: ChatErrorCode; provider: ProviderName | null };

/** For a call someone is watching: give up on a slow or busy provider early and try the next one. */
export interface AskOptions {
  interactive: true;
  timeoutMs: number;
  /** Ask this provider only. */
  only?: ProviderName;
  /** Leave this provider out. */
  exclude?: ProviderName;
  /** A provider whose own pacing would take longer than this is not waited for at all. */
  maxPaceWaitMs?: number;
}

/** An interactive call moves on rather than sleeping longer than this for a rate limit. */
export const INTERACTIVE_MAX_WAIT_MS = 8_000;

/** Where classified intents are kept (ioredis satisfies it). */
export interface AiCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", ttlSeconds: number): Promise<unknown>;
}

/** What the filler's AI step needs for one run. */
export interface IntentMemory {
  /** "NONE" = the user unlinked it: never classified again. */
  get(label: string): string | undefined;
  record(label: string, intent: string): void;
}

export interface AiSession {
  context: AiContext;
  facts: KnownFacts;
  cache?: AiCache;
  /** Wordings already linked to a rule's question (the question bank). The same guards apply as to a fresh answer. */
  intents?: IntentMemory;
  ask(task: AiTask, messages: ChatMessage[], maxTokens: number, signal: AbortSignal, options?: AskOptions): Promise<AskResult>;
  /**
   * One question about a picture, to a provider that takes images; counted in the same caps. Absent = none configured.
   * The caller must have masked the image (eyes/eyes.ts).
   */
  see?(prompt: string, png: Buffer, maxTokens: number, signal: AbortSignal): Promise<AskResult>;
  /** Tokens per minute of the provider tried first for `task`; undefined = no token budget. Batches are cut to fit it. */
  tokenBudget?(task: AiTask): number | undefined;
  /** `capped`: a call was refused because the day's or this session's calls are used up. */
  usage(): { calls: number; byProvider: Partial<Record<ProviderName, number>>; capped?: "DAY" | "RUN" };
}

export interface AiEnv extends ProviderEnv {
  GROQ_TPM: number;
  GROQ_RPM: number;
  GEMINI_RPM: number;
  AI_MAX_CALLS_PER_RUN: number;
  AI_DAILY_CALL_CAP: number;
}

export interface AiRuntime {
  /** `FORM` = filling an application, which may use the whole daily cap; everything else stops earlier (ai-quota.ts). */
  createSession(userId: string, context: AiContext, facts: KnownFacts, use?: AiUse): AiSession;
}

/** Null when no provider is configured: the AI step then does not exist. */
export function createAiRuntime(env: AiEnv, deps: { fetch: FetchLike; redis: CounterRedis & Partial<AiCache>; clock: Clock; timeoutMs?: number }): AiRuntime | null {
  if (providersFor(env, "FAST").length === 0) return null;
  const pacers: Partial<Record<ProviderName, Pacer>> = {
    groq: new Pacer({ requestsPerMinute: env.GROQ_RPM, tokensPerMinute: env.GROQ_TPM }, deps.clock),
    gemini: new Pacer({ requestsPerMinute: env.GEMINI_RPM }, deps.clock),
    // Its own allowance per minute, so its own pacer.
    "gemini-lite": new Pacer({ requestsPerMinute: env.GEMINI_RPM }, deps.clock),
  };

  return {
    createSession(userId, context, facts, use = "OTHER") {
      let calls = 0;
      let capped: "DAY" | "RUN" | undefined;
      const byProvider: Partial<Record<ProviderName, number>> = {};

      const { get, set } = deps.redis;
      const before = (name: ProviderName, tokens: number, signal: AbortSignal) => async () => {
        if (calls >= env.AI_MAX_CALLS_PER_RUN) {
          capped ??= "RUN";
          return false;
        }
        await pacers[name]?.acquire(tokens, signal);
        let allowed: boolean;
        try {
          allowed = await consumeDailyAiCall(deps.redis, userId, name, env.AI_DAILY_CALL_CAP, deps.clock.now(), use);
        } catch {
          return false; // fail closed: without the counter the cap cannot be enforced
        }
        if (!allowed) {
          capped = "DAY";
          return false;
        }
        calls += 1;
        byProvider[name] = (byProvider[name] ?? 0) + 1;
        return true;
      };
      // Only Gemini's configured model is known to take images.
      const eyes = providersFor(env, "WRITE").find((p) => p.name === "gemini");
      return {
        context,
        facts,
        ...(get && set ? { cache: { get: get.bind(deps.redis), set: set.bind(deps.redis) } } : {}),
        usage: () => ({ calls, byProvider: { ...byProvider }, ...(capped ? { capped } : {}) }),
        ...(eyes
          ? {
              async see(prompt: string, png: Buffer, maxTokens: number, signal: AbortSignal): Promise<AskResult> {
                const message: VisionMessage = {
                  role: "user",
                  content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: `data:image/png;base64,${png.toString("base64")}` } }],
                };
                // About what a small image costs.
                const tokens = estimateTokens(prompt.length + 4000, maxTokens);
                const result = await chatCompletion(eyes, { messages: [message], maxTokens }, signal, {
                  fetch: deps.fetch,
                  clock: deps.clock,
                  timeoutMs: deps.timeoutMs ?? 20_000,
                  maxRetries: 0,
                  beforeRequest: before(eyes.name, tokens, signal),
                });
                return result.ok ? { ok: true, text: result.text, provider: eyes.name } : { ok: false, code: result.code, provider: eyes.name };
              },
            }
          : {}),
        tokenBudget: (task) => (providersFor(env, task)[0]?.name === "groq" ? env.GROQ_TPM : undefined),
        async ask(task, messages, maxTokens, signal, options) {
          const tokens = estimateTokens(messages.reduce((sum, m) => sum + m.content.length, 0), maxTokens);
          let last: AskResult = { ok: false, code: "CAP", provider: null };
          let order = providersFor(env, task);
          const busy = (name: ProviderName) => {
            const wait = pacers[name]?.delayFor(tokens) ?? 0;
            return wait > INTERACTIVE_MAX_WAIT_MS ? wait : 0;
          };
          if (options?.interactive) {
            order = order.filter((p) => p.name !== options.exclude && (options.only === undefined || p.name === options.only));
            const limit = options.maxPaceWaitMs;
            if (limit !== undefined) {
              order = order.filter((p) => (pacers[p.name]?.delayFor(tokens) ?? 0) <= limit);
              last = { ok: false, code: "RATE_LIMITED", provider: null };
            }
            // A provider whose own pacing would stall the call goes to the back of the line.
            order = [...order].sort((a, b) => busy(a.name) - busy(b.name));
          }
          for (const [i, provider] of order.entries()) {
            const isLast = i === order.length - 1;
            // After a failure, a rate limit is not slept out: the caller gets the failure now.
            if (options?.interactive && i > 0 && busy(provider.name) > 0) continue;
            const result = await chatCompletion(provider, { messages, maxTokens }, signal, {
              fetch: deps.fetch,
              clock: deps.clock,
              ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
              ...(options?.interactive ? { timeoutMs: options.timeoutMs, maxRetries: isLast ? 1 : 0, maxRetryAfterMs: INTERACTIVE_MAX_WAIT_MS } : {}),
              beforeRequest: before(provider.name, tokens, signal),
            });
            if (result.ok) return { ok: true, text: result.text, provider: provider.name };
            last = { ok: false, code: result.code, provider: provider.name };
            if (result.code === "CAP") break;
          }
          return last;
        },
      };
    },
  };
}
