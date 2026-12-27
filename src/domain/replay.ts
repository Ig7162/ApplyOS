/**
 * A parked answer is typed back only if it would still be allowed today. Pure. What the user typed is theirs and always
 * stays; a model's answer passes the same checks a new one must (the rules' own are in follow-up-step.ts `replayed`).
 */
import { aiBlockReason, unsupportedDraft, type AiContext, type AiQuestionKind, type KnownFacts } from "./ai-answer";
import type { PreparedHit } from "./prepared";
import { isWorkStatusLabel } from "./work-status";

export interface ReplayQuestion {
  label: string;
  kind: string;
  options?: readonly string[] | undefined;
  help?: string | undefined;
}

export function stillAllowed(question: ReplayQuestion, hit: Pick<PreparedHit, "origin" | "value">, context: AiContext, facts: KnownFacts): boolean {
  if (hit.origin !== "ai" && hit.origin !== "draft") return true;
  // A menu not yet opened offers no list to judge by: a status question is never a model's on its wording alone.
  if (isWorkStatusLabel(question.label.toLowerCase())) return false;
  const asked = { label: question.label, kind: question.kind as AiQuestionKind, ...(question.options ? { options: [...question.options] } : {}), ...(question.help ? { help: question.help } : {}) };
  if (aiBlockReason(asked, facts) !== null) return false;
  const written = hit.origin === "draft" || question.kind === "textarea";
  return !written || [hit.value].flat().every((text) => unsupportedDraft(String(text), context) === null);
}
