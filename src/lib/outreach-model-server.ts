import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { env } from "./env";
import { createAnthropicOutreachModel, type OutreachModel } from "./outreach-model";

const g = globalThis as unknown as { applyosOutreachModel?: OutreachModel };

/** Null when ANTHROPIC_API_KEY is not set. The key stays on the server and is never logged. */
export function getOutreachModel(): OutreachModel | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  g.applyosOutreachModel ??= createAnthropicOutreachModel(new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }), env.OUTREACH_MODEL);
  return g.applyosOutreachModel;
}
