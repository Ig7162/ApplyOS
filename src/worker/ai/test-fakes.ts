import type { Clock } from "./pacer";
import type { AiEnv } from "./session";

/** Test doubles for the AI step: a clock that only moves when slept on, a counter store and a scripted fetch. */
export function fakeClock(start = Date.UTC(2026, 11, 21)): Clock & { sleeps: number[] } {
  let now = start;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => now,
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      sleeps.push(ms);
      now += ms;
    },
  };
}

export function fakeCounters() {
  const values = new Map<string, number>();
  return {
    values,
    incr: async (key: string) => {
      const next = (values.get(key) ?? 0) + 1;
      values.set(key, next);
      return next;
    },
    expire: async () => 1,
  };
}

export const aiEnv = (over: Partial<AiEnv> = {}): AiEnv => ({
  GROQ_API_KEY: "gk",
  GEMINI_API_KEY: "mk",
  OPENROUTER_MODEL: "or-model",
  OLLAMA_BASE_URL: "http://host.docker.internal:11434/v1",
  AI_FAST_MODEL: "openai/gpt-oss-120b",
  AI_WRITE_MODEL: "gemini-3.8-flash",
  GROQ_TPM: 100_000,
  GROQ_RPM: 30,
  GEMINI_RPM: 10,
  AI_MAX_CALLS_PER_RUN: 25,
  AI_DAILY_CALL_CAP: 300,
  ...over,
});

export const completion = (content: string): Response => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

export interface SentRequest {
  url: string;
  headers: Record<string, string>;
  body: { model: string; messages: Array<{ role: string; content: string }> } & Record<string, unknown>;
}

export function fakeFetch(handler: (req: SentRequest, n: number) => Response | Promise<Response>) {
  const sent: SentRequest[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const req: SentRequest = { url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) as SentRequest["body"] };
    sent.push(req);
    return handler(req, sent.length);
  };
  return { fetch, sent };
}
