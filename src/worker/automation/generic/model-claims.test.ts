import { describe, expect, it } from "vitest";
import type { AiContext, AiQuestion } from "@/domain/ai-answer";
import { acceptValue, draftRefusal, type AgentAction } from "./model";

const context: AiContext = {
  candidate: { name: "Sam", education: [], experience: [], skills: [{ name: "Languages", keywords: ["TypeScript"] }], projects: [], certifications: [], links: [], commonAnswers: {} },
  job: { company: "Globex", title: "Engineer" },
};
const question: AiQuestion = { id: "g1", label: "Your experience", kind: "textarea", required: true, multi: false };
const fill = (value: string): AgentAction => ({ type: "fill", aid: "g1", value });

describe("the agent loop's drafts", () => {
  it("refuses a technology the candidate does not list, with a code", () => {
    expect(acceptValue(fill("I ran workloads on AWS."), question, context)).toBeNull();
    expect(draftRefusal(fill("I ran workloads on AWS."), question, context)).toBe("UNSUPPORTED_TECH");
  });
  it("accepts one they do", () => {
    expect(acceptValue(fill("I write TypeScript."), question, context)).toEqual(["I write TypeScript."]);
    expect(draftRefusal(fill("I write TypeScript."), question, context)).toBeNull();
  });
  it("leaves choices alone", () => {
    const choice: AiQuestion = { ...question, kind: "select", options: ["AWS", "None"] };
    expect(acceptValue({ type: "select", aid: "g1", value: "AWS" }, choice, context)).toEqual(["AWS"]);
  });
});
