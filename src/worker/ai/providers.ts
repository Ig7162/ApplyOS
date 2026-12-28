export type ProviderName = "groq" | "gemini" | "gemini-lite" | "openrouter" | "ollama";
export type AiTask = "FAST" | "WRITE";

export interface ProviderConfig {
  name: ProviderName;
  baseUrl: string;
  apiKey?: string;
  model: string;
}

/**
 * The hosts are constants on purpose: this is the allowlist for where profile data and keys may be sent. Only Ollama's
 * address is configurable, because it is the user's own machine.
 */
export const PROVIDER_BASE_URLS = {
  groq: "https://api.groq.com/openai/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  "gemini-lite": "https://generativelanguage.googleapis.com/v1beta/openai",
  openrouter: "https://openrouter.ai/api/v1",
} as const;

/**
 * Gemini's smaller model, on the same key. Google gives each model a free daily allowance of its own, and this one's is
 * far larger, so it takes over when both first choices are spent. It never goes first: it writes less well.
 */
export const GEMINI_LITE_MODEL = "gemini-3.5-flash-lite";

export interface ProviderEnv {
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL: string;
  OLLAMA_MODEL?: string;
  OLLAMA_BASE_URL: string;
  AI_FAST_MODEL: string;
  AI_WRITE_MODEL: string;
}

/** Configured providers, in the order they are tried for `task`. Empty = the AI step is off. */
export function providersFor(env: ProviderEnv, task: AiTask): ProviderConfig[] {
  const groq: ProviderConfig[] = env.GROQ_API_KEY
    ? [{ name: "groq", baseUrl: PROVIDER_BASE_URLS.groq, apiKey: env.GROQ_API_KEY, model: env.AI_FAST_MODEL }]
    : [];
  const gemini: ProviderConfig[] = env.GEMINI_API_KEY
    ? [{ name: "gemini", baseUrl: PROVIDER_BASE_URLS.gemini, apiKey: env.GEMINI_API_KEY, model: env.AI_WRITE_MODEL }]
    : [];
  const extras: ProviderConfig[] = [
    ...(env.GEMINI_API_KEY
      ? [{ name: "gemini-lite" as const, baseUrl: PROVIDER_BASE_URLS["gemini-lite"], apiKey: env.GEMINI_API_KEY, model: GEMINI_LITE_MODEL }]
      : []),
    ...(env.OPENROUTER_API_KEY
      ? [{ name: "openrouter" as const, baseUrl: PROVIDER_BASE_URLS.openrouter, apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL }]
      : []),
    ...(env.OLLAMA_MODEL ? [{ name: "ollama" as const, baseUrl: env.OLLAMA_BASE_URL.replace(/\/+$/, ""), model: env.OLLAMA_MODEL }] : []),
  ];
  return task === "FAST" ? [...groq, ...gemini, ...extras] : [...gemini, ...groq, ...extras];
}

/** Optional request fields; dropped and retried once if a provider answers 400. */
export function extraParams(p: ProviderConfig): Record<string, unknown> {
  const json = { response_format: { type: "json_object" } };
  if (p.name === "groq" && p.model.startsWith("openai/gpt-oss")) return { ...json, reasoning_effort: "low", include_reasoning: false };
  if ((p.name === "gemini" || p.name === "gemini-lite") && p.model.startsWith("gemini-3")) return { ...json, reasoning_effort: "low" };
  if (p.name === "gemini" && p.model.startsWith("gemini-2.5-flash")) return { ...json, reasoning_effort: "none" };
  return json;
}
