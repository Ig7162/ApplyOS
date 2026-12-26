/** Which provider writes a draft first, and how much posting it is sent. Pure. */
import { estimateTokens } from "./ai-pacing";
import type { SourceResume } from "./resume-facts";
import { buildTailorPrompt, type TailorPrompt } from "./resume-tailor";

/** A shorter posting is tried before giving up on the fast provider. */
export const COMPACT_POSTING_CHARS = 2000;

const fits = (p: TailorPrompt, budget: number) => estimateTokens(p.messages.reduce((n, m) => n + m.content.length, 0), p.maxTokens) <= budget;

/**
 * FAST (Groq) answers in seconds but has a tokens-per-minute budget: use it when the request fits, with a shorter
 * posting if that is what it takes. Otherwise WRITE, which has no token budget. `fastBudget` undefined = no Groq.
 */
export function planTailorCall(
  source: SourceResume,
  job: { company: string; title: string; posting: string },
  fastBudget: number | undefined,
): { task: "FAST" | "WRITE"; prompt: TailorPrompt } {
  const full = buildTailorPrompt(source, job);
  if (fastBudget === undefined) return { task: "WRITE", prompt: full };
  if (fits(full, fastBudget)) return { task: "FAST", prompt: full };
  const compact = buildTailorPrompt(source, job, COMPACT_POSTING_CHARS);
  return fits(compact, fastBudget) ? { task: "FAST", prompt: compact } : { task: "WRITE", prompt: full };
}
