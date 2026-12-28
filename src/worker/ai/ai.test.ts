import { describe, expect, it } from "vitest";
import { paceDelayMs } from "@/domain/ai-pacing";
import { buildAiContext } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { loadWorkerEnv } from "../env";
import { chatCompletion, retryAfterMs, type ChatDeps } from "./client";
import { Pacer } from "./pacer";
import { GEMINI_LITE_MODEL, providersFor, type ProviderConfig } from "./providers";
import { createAiRuntime, type AiEnv } from "./session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch } from "./test-fakes";

const groq: ProviderConfig = { name: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gk", model: "openai/gpt-oss-120b" };
const request = { messages: [{ role: "user" as const, content: "hi" }], maxTokens: 10 };
const live = new AbortController().signal;
const status = (code: number, headers: Record<string, string> = {}) => new Response("{}", { status: code, headers });

function deps(fetch: ChatDeps["fetch"], clock = fakeClock()): ChatDeps {
  return { fetch, clock, beforeRequest: async () => true };
}

describe("chatCompletion", () => {
  it("posts an OpenAI-style request with JSON mode", async () => {
    const f = fakeFetch(() => completion("{}"));
    expect(await chatCompletion(groq, request, live, deps(f.fetch))).toEqual({ ok: true, text: "{}" });
    expect(f.sent[0]?.url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(f.sent[0]?.headers.authorization).toBe("Bearer gk");
    expect(f.sent[0]?.body).toMatchObject({ model: "openai/gpt-oss-120b", response_format: { type: "json_object" }, max_completion_tokens: 10 });
  });

  it("retries 429 and 5xx twice, honouring Retry-After, else backing off", async () => {
    const clock = fakeClock();
    const f = fakeFetch((_r, n) => (n === 1 ? status(429, { "retry-after": "7" }) : n === 2 ? status(503) : completion("ok")));
    expect(await chatCompletion(groq, request, live, deps(f.fetch, clock))).toEqual({ ok: true, text: "ok" });
    expect(clock.sleeps).toEqual([7000, 2000]);

    const g = fakeFetch(() => status(429));
    expect(await chatCompletion(groq, request, live, deps(g.fetch))).toEqual({ ok: false, code: "RATE_LIMITED" });
    expect(g.sent).toHaveLength(3);
  });

  it("gives up at once on a long Retry-After (spent quota)", async () => {
    const f = fakeFetch(() => status(429, { "retry-after": "3600" }));
    expect(await chatCompletion(groq, request, live, deps(f.fetch))).toEqual({ ok: false, code: "RATE_LIMITED" });
    expect(f.sent).toHaveLength(1);
  });

  it("drops optional fields once on a 400, does not retry other errors", async () => {
    const f = fakeFetch((_r, n) => (n === 1 ? status(400) : completion("ok")));
    expect((await chatCompletion(groq, request, live, deps(f.fetch))).ok).toBe(true);
    expect(f.sent[1]?.body).not.toHaveProperty("response_format");
    const g = fakeFetch(() => status(401));
    expect(await chatCompletion(groq, request, live, deps(g.fetch))).toEqual({ ok: false, code: "HTTP_ERROR" });
    expect(g.sent).toHaveLength(1);
  });

  it("times out, reports bad bodies, and lets the run's own abort through", async () => {
    // Like real fetch: rejects when the signal is or becomes aborted.
    const hang = (_u: string, init: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        if (init.signal?.aborted) rej(new Error("x"));
        init.signal?.addEventListener("abort", () => rej(new Error("x")));
      });
    expect(await chatCompletion(groq, request, live, { ...deps(hang), timeoutMs: 5 })).toEqual({ ok: false, code: "TIMEOUT" });
    expect(await chatCompletion(groq, request, live, deps(async () => new Response("<html>", { status: 200 })))).toEqual({ ok: false, code: "BAD_RESPONSE" });
    const ac = new AbortController();
    const run = chatCompletion(groq, request, ac.signal, deps(hang));
    ac.abort(new Error("cancelled"));
    await expect(run).rejects.toThrow("cancelled");
  });

  it("reads Retry-After as seconds or a date", () => {
    expect(retryAfterMs("2", 0)).toBe(2000);
    expect(retryAfterMs(new Date(5000).toUTCString(), 0)).toBe(5000);
    expect(retryAfterMs("soon", 0)).toBeNull();
    expect(retryAfterMs(null, 0)).toBeNull();
  });
});

const context = buildAiContext({
  resume: { schemaVersion: 1, basics: { fullName: "A B", email: "a@b.co", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
  answers: buildCandidateAnswers(
    { schemaVersion: 1, basics: { fullName: "A B", email: "a@b.co", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
    {},
  ),
  job: { company: "C", title: "T" },
});
const facts = { workAuthorization: false, sponsorship: false, relocation: false, previouslyEmployed: false };

function session(env: Partial<AiEnv>, handler: Parameters<typeof fakeFetch>[0], counters = fakeCounters()) {
  const f = fakeFetch(handler);
  const clock = fakeClock();
  const runtime = createAiRuntime(aiEnv(env), { fetch: f.fetch, redis: counters, clock });
  if (!runtime) throw new Error("expected a runtime");
  return { ...f, clock, counters, s: runtime.createSession("u1", context, facts) };
}
const hosts = (sent: Array<{ url: string }>) => sent.map((r) => new URL(r.url).hostname);
const GROQ = "api.groq.com";
const GEMINI = "generativelanguage.googleapis.com";

describe("routing and fallback", () => {
  it("FAST goes to Groq, WRITE to Gemini, each with its own model", async () => {
    const t = session({}, () => completion("ok"));
    await t.s.ask("FAST", request.messages, 10, live);
    await t.s.ask("WRITE", request.messages, 10, live);
    expect(hosts(t.sent)).toEqual([GROQ, GEMINI]);
    expect(t.sent.map((r) => r.body.model)).toEqual(["openai/gpt-oss-120b", "gemini-3.8-flash"]);
    expect(t.s.usage()).toEqual({ calls: 2, byProvider: { groq: 1, gemini: 1 } });
  });

  it.each([
    ["FAST", GROQ, GEMINI],
    ["WRITE", GEMINI, GROQ],
  ] as const)("%s falls back when its provider keeps failing", async (task, first, second) => {
    const t = session({}, (r) => (r.url.includes(first) ? status(500) : completion("ok")));
    expect(await t.s.ask(task, request.messages, 10, live)).toMatchObject({ ok: true });
    expect(hosts(t.sent)).toEqual([first, first, first, second]);
  });

  it("a missing key routes to the other provider; extras come last; none = no runtime", async () => {
    const t = session({ GROQ_API_KEY: undefined }, () => completion("ok"));
    await t.s.ask("FAST", request.messages, 10, live);
    expect(hosts(t.sent)).toEqual([GEMINI]);
    const names = providersFor(aiEnv({ OPENROUTER_API_KEY: "o", OLLAMA_MODEL: "llama" }), "WRITE").map((p) => p.name);
    expect(names).toEqual(["gemini", "groq", "gemini-lite", "openrouter", "ollama"]);
    const off = createAiRuntime(aiEnv({ GROQ_API_KEY: undefined, GEMINI_API_KEY: undefined }), { fetch: t.fetch, redis: fakeCounters(), clock: fakeClock() });
    expect(off).toBeNull();
  });

  it("returns the failure when every provider fails", async () => {
    const t = session({}, () => status(401));
    expect(await t.s.ask("FAST", request.messages, 10, live)).toEqual({ ok: false, code: "HTTP_ERROR", provider: "gemini-lite" });
  });

  it("goes to the small Gemini model, on the same key, once both first choices are rate limited", async () => {
    const spent = () => new Response("", { status: 429, headers: { "retry-after": "3600" } });
    const t = session({}, (r) => (r.body.model === GEMINI_LITE_MODEL ? completion("ok") : spent()));
    for (const task of ["FAST", "WRITE"] as const) expect(await t.s.ask(task, request.messages, 10, live)).toEqual({ ok: true, text: "ok", provider: "gemini-lite" });
    expect(t.sent.map((r) => r.body.model)).toEqual([
      "openai/gpt-oss-120b", "gemini-3.8-flash", GEMINI_LITE_MODEL,
      "gemini-3.8-flash", "openai/gpt-oss-120b", GEMINI_LITE_MODEL,
    ]);
    expect(t.sent[2]!.headers.authorization).toBe(t.sent[1]!.headers.authorization);
    expect(t.s.usage().byProvider).toEqual({ groq: 2, gemini: 2, "gemini-lite": 2 });
  });
});

describe("caps", () => {
  it("per run, counting retries", async () => {
    const t = session({ AI_MAX_CALLS_PER_RUN: 2 }, () => status(500));
    expect(await t.s.ask("FAST", request.messages, 10, live)).toMatchObject({ ok: false, code: "CAP" });
    expect(t.sent).toHaveLength(2);
  });

  it("per user per day in Redis, also counted per provider", async () => {
    const counters = fakeCounters();
    const t = session({ AI_DAILY_CALL_CAP: 1 }, () => completion("ok"), counters);
    expect((await t.s.ask("FAST", request.messages, 10, live)).ok).toBe(true);
    expect(await t.s.ask("FAST", request.messages, 10, live)).toMatchObject({ ok: false, code: "CAP" });
    expect(counters.values.get("applyos:ai:u1:2026-12-21:groq")).toBe(1);
  });

  it("fails closed when the counter store is down", async () => {
    const t = session({}, () => completion("ok"), { ...fakeCounters(), incr: async () => Promise.reject(new Error("down")) });
    expect(await t.s.ask("FAST", request.messages, 10, live)).toMatchObject({ ok: false, code: "CAP" });
    expect(t.sent).toHaveLength(0);
  });
});

describe("pacing", () => {
  it("computes the wait from the sliding window", () => {
    const limits = { requestsPerMinute: 2, tokensPerMinute: 100 };
    expect(paceDelayMs([], 0, 500, limits)).toBe(0);
    expect(paceDelayMs([{ atMs: 0, tokens: 80 }], 1000, 30, limits)).toBe(59_000);
    expect(paceDelayMs([{ atMs: 0, tokens: 1 }, { atMs: 10_000, tokens: 1 }], 20_000, 1, limits)).toBe(40_000);
  });

  it("waits on a fake clock before calling instead of hitting 429", async () => {
    const clock = fakeClock();
    const pacer = new Pacer({ requestsPerMinute: 10, tokensPerMinute: 6000 }, clock);
    await pacer.acquire(4000, live);
    await pacer.acquire(1500, live);
    expect(clock.sleeps).toEqual([]);
    await pacer.acquire(1000, live);
    expect(clock.sleeps).toEqual([60_000]);
  });

  it("paces Gemini by requests per minute through the session", async () => {
    const t = session({ GEMINI_RPM: 1 }, () => completion("ok"));
    await t.s.ask("WRITE", request.messages, 10, live);
    await t.s.ask("WRITE", request.messages, 10, live);
    expect(t.clock.sleeps).toEqual([60_000]);
  });
});

describe("env", () => {
  const base = { DATABASE_URL: "postgres://x", REDIS_URL: "redis://x", RUNNER_SECRET_KEY: "k".repeat(32) };
  it("treats compose's empty strings as unset", () => {
    const env = loadWorkerEnv({ ...base, GROQ_API_KEY: "", AI_WRITE_MODEL: "", GROQ_TPM: "", OLLAMA_BASE_URL: "" } as never);
    expect(env).toMatchObject({ AI_FAST_MODEL: "openai/gpt-oss-120b", AI_WRITE_MODEL: "gemini-3.8-flash", GROQ_TPM: 6000, AI_MAX_CALLS_PER_RUN: 25, AI_DAILY_CALL_CAP: 600 });
    expect(env.GROQ_API_KEY).toBeUndefined();
    expect(providersFor(env, "FAST")).toEqual([]);
  });
});
