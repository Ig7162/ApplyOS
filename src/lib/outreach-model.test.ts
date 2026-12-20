import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { GenerationError } from "@/domain/outreach-generation";
import { createAnthropicOutreachModel } from "./outreach-model";

function fakeClient(content: unknown[]) {
  const calls: unknown[] = [];
  const client = {
    messages: {
      async create(params: unknown, options: unknown) {
        calls.push({ params, options });
        return { content };
      },
    },
  } as unknown as Anthropic;
  return { client, calls };
}

const prompt = { system: "sys", user: "usr" };

describe("createAnthropicOutreachModel", () => {
  it("forces the write_outreach tool and returns its input", async () => {
    const { client, calls } = fakeClient([{ type: "text", text: "thinking" }, { type: "tool_use", name: "write_outreach", input: { message: "hi" } }]);
    const model = createAnthropicOutreachModel(client, "claude-sonnet-5-5");
    await expect(model.generate(prompt)).resolves.toEqual({ message: "hi" });

    const { params, options } = calls[0] as { params: Record<string, unknown>; options: Record<string, unknown> };
    expect(params).toMatchObject({
      model: "claude-sonnet-5-5",
      system: "sys",
      messages: [{ role: "user", content: "usr" }],
      tool_choice: { type: "tool", name: "write_outreach" },
    });
    expect(options).toMatchObject({ timeout: 30_000, maxRetries: 1 });
    expect(model.modelName).toBe("claude-sonnet-5-5");
  });

  it("fails clearly when the model returns no tool call", async () => {
    const { client } = fakeClient([{ type: "text", text: "no tool" }]);
    await expect(createAnthropicOutreachModel(client, "m").generate(prompt)).rejects.toBeInstanceOf(GenerationError);
  });
});
