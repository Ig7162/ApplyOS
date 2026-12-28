import { describe, expect, it } from "vitest";
import type { AiContext, AiQuestion } from "@/domain/ai-answer";
import { acceptValue, draftRefusal, draftRest, needsCheck, type AgentAction } from "./model";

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
  it("asks again for a draft that cannot be typed as it is, and knows what is left of one that claims too much", () => {
    expect(draftRefusal(fill("I love [Company]."), question, context)).toBe("UNUSABLE_DRAFT");
    const kept = "I enjoy building tools that people use every day and I care about clear, careful work. I like small teams that ship often and talk to the people they build for.";
    expect(draftRest(fill(`${kept} I ran workloads on AWS.`), question, context)).toBe(kept);
    expect(draftRest(fill("I ran workloads on AWS."), question, context)).toBeNull();
  });
  it("holds a picked option to the same data", () => {
    const choice: AiQuestion = { ...question, kind: "select", options: ["AWS", "TypeScript", "None"] };
    const pick = (value: string): AgentAction => ({ type: "select", aid: "g1", value });
    expect(acceptValue(pick("AWS"), choice, context)).toBeNull();
    expect(draftRefusal(pick("AWS"), choice, context)).toBe("UNSUPPORTED_ANSWER");
    expect(acceptValue(pick("TypeScript"), choice, context)).toEqual(["TypeScript"]);
    expect(draftRefusal(pick("TypeScript"), choice, context)).toBeNull();
  });
  it("marks a willingness for the user to check", () => {
    const willing: AiQuestion = { ...question, label: "Are you comfortable with a fast pace?", kind: "radio", options: ["Yes", "No"] };
    expect(needsCheck(willing, ["Yes"], context)).toBe(true);
  });
});
