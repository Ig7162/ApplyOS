import { describe, expect, it } from "vitest";
import { aiReviewDetail } from "@/worker/automation/ai-step";
import { fakeCounters } from "@/worker/ai/test-fakes";
import { consumeDailyAiCall, type AiUse } from "./ai-quota";

const NOW = Date.UTC(2026, 11, 28);

describe("the daily AI cap", () => {
  const spender = () => {
    const redis = fakeCounters();
    return async (use: AiUse, times: number) => {
      let allowed = 0;
      for (let i = 0; i < times; i++) if (await consumeDailyAiCall(redis, "u1", "groq", 10, NOW, use)) allowed += 1;
      return allowed;
    };
  };

  it("keeps part of the day for filling forms, however often everything else asks", async () => {
    const spend = spender();
    expect(await spend("OTHER", 50)).toBe(6);
    expect(await spend("FORM", 50)).toBe(4);
  });
  it("lets forms use all of it", async () => {
    expect(await spender()("FORM", 50)).toBe(10);
  });
});

describe("the review message when a limit stopped the AI", () => {
  it("says so instead of leaving blanks unexplained", () => {
    expect(aiReviewDetail([], { capped: "DAY" })).toContain("Today's AI limit was reached");
    expect(aiReviewDetail(["Why us?"], { capped: "RUN" })).toMatch(/all the AI calls.*AI drafted 1 answer: Why us\?/);
  });
  it("says nothing when none did", () => {
    expect(aiReviewDetail([])).toBeUndefined();
  });
});
