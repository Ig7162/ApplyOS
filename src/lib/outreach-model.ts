import type Anthropic from "@anthropic-ai/sdk";
import { GenerationError, WRITE_OUTREACH_TOOL, type OutreachPrompt } from "@/domain/outreach-generation";

export interface OutreachModel {
  readonly modelName: string;
  /** Returns the model's structured answer, still untrusted. */
  generate(prompt: OutreachPrompt): Promise<unknown>;
}

/** Forces a single `write_outreach` tool call so the answer is structured JSON, not free text to parse. */
export function createAnthropicOutreachModel(client: Anthropic, modelName: string): OutreachModel {
  return {
    modelName,
    async generate(prompt) {
      const response = await client.messages.create(
        {
          model: modelName,
          max_tokens: 800,
          system: prompt.system,
          messages: [{ role: "user", content: prompt.user }],
          tools: [WRITE_OUTREACH_TOOL],
          tool_choice: { type: "tool", name: WRITE_OUTREACH_TOOL.name },
        },
        { timeout: 30_000, maxRetries: 1 },
      );
      for (const block of response.content) {
        if (block.type === "tool_use") return block.input;
      }
      throw new GenerationError("INVALID_OUTPUT", "The model did not return a draft");
    },
  };
}
