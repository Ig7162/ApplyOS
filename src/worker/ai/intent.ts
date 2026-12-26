import { createHash } from "node:crypto";
import type { CandidateAnswers } from "@/domain/candidate-answers";
import { normalizeLabel } from "@/domain/form-field-mapping";
import {
  buildIntentMessages,
  canonicalLabel,
  isClassifiable,
  MAX_INTENT_QUESTIONS,
  parseIntentReply,
  questionIntentSchema,
  type IntentField,
  type QuestionIntent,
} from "@/domain/question-intent";
import type { AutomationLog } from "../automation/types";
import type { AiSession } from "./session";

/** The one classifier call per page, cached by wording. Logs counts only, never labels, prompts or replies. */

export const INTENT_CACHE_TTL_S = 30 * 24 * 3600;

export function intentCacheKey(field: Pick<IntentField, "label" | "kind" | "options">): string {
  const material = JSON.stringify([normalizeLabel(field.label), field.kind, [...(field.options ?? [])].sort()]);
  return `applyos:intent:${createHash("sha256").update(material).digest("hex")}`;
}

/** Field key -> the label to call the mapping rules with. Empty on any failure (rules only). */
export async function intentLabels(
  ai: AiSession | undefined,
  answers: CandidateAnswers,
  fields: readonly IntentField[],
  opts: { signal: AbortSignal; log: AutomationLog },
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ai) return out;
  const eligible = fields.filter(isClassifiable);
  if (eligible.length === 0) return out;

  const intents = new Map<string, QuestionIntent>();
  const missing = new Map<string, IntentField>();
  let cached = 0;
  for (const f of eligible) {
    const key = intentCacheKey(f);
    const linked = questionIntentSchema.safeParse(ai.intents?.get(f.label));
    if (linked.success) {
      intents.set(key, linked.data);
      cached += 1;
      continue;
    }
    let stored: string | null = null;
    try {
      stored = (await ai.cache?.get(key)) ?? null;
    } catch {
      return out; // Redis down: no calls, the rules alone.
    }
    const hit = questionIntentSchema.safeParse(stored);
    if (hit.success) {
      intents.set(key, hit.data);
      cached += 1;
    } else missing.set(key, f);
  }

  let outcome: "OK" | "CACHED" | "FAILED" = "CACHED";
  if (missing.size > 0) {
    const asked = [...missing].slice(0, MAX_INTENT_QUESTIONS).map(([cacheKey, f], i) => ({ cacheKey, id: `i${i + 1}`, label: f.label, kind: f.kind, options: f.options }));
    const res = await ai.ask("FAST", buildIntentMessages(asked), Math.min(1500, 300 + 60 * asked.length), opts.signal);
    const parsed = res.ok ? parseIntentReply(res.text, new Set(asked.map((a) => a.id))) : null;
    outcome = parsed ? "OK" : "FAILED";
    for (const a of asked) {
      const intent = parsed?.get(a.id);
      if (!intent) continue;
      intents.set(a.cacheKey, intent);
      await ai.cache?.set(a.cacheKey, intent, "EX", INTENT_CACHE_TTL_S).catch(() => undefined);
    }
  }

  const employers = [answers.currentCompany, ...(answers.history?.work ?? []).filter((w) => !w.endDate).map((w) => w.company)].filter((e): e is string => !!e);
  for (const f of eligible) {
    const intent = intents.get(intentCacheKey(f));
    const label = intent ? canonicalLabel(intent, f, { company: ai.context.job.company, employers }) : null;
    if (label !== null) {
      out.set(f.key, label);
      if (intent) ai.intents?.record(f.label, intent);
    }
  }
  opts.log("ai.intent", { fields: eligible.length, cached, matched: out.size, outcome });
  return out;
}
