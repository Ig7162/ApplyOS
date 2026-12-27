import { describe, expect, it } from "vitest";
import { followUpCondition } from "./follow-up";
import { stillAllowed } from "./replay";
import type { AiContext, KnownFacts } from "./ai-answer";
import { replayed } from "../worker/automation/follow-up-step";

const context: AiContext = {
  candidate: { name: "Zelda Quimby", education: [], experience: [{ company: "Initech", title: "Intern", start: "2026-06", end: "present", highlights: ["Built a Playwright test suite"] }], skills: [{ name: "Testing", keywords: ["Playwright"] }], projects: [], certifications: [], commonAnswers: {}, links: [] },
  job: { company: "Acme", title: "Software Engineer" },
};
const facts: KnownFacts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
const essay = { label: "Why should we hire you?", kind: "textarea" };

describe("a parked answer is typed back only if it would be allowed today", () => {
  it("drops an old AI essay the draft checks now refuse, and keeps the user's own", () => {
    const value = "I have worked in a distributed team across time zones and wrote documentation for hand-offs.";
    expect(stillAllowed(essay, { origin: "draft", value }, context, facts)).toBe(false);
    expect(stillAllowed(essay, { origin: "you", value }, context, facts)).toBe(true);
    expect(stillAllowed(essay, { origin: "draft", value: "I built a Playwright test suite and would like to build more." }, context, facts)).toBe(true);
  });

  it("drops an old AI draft that denies an experience or says where they worked", () => {
    for (const value of ["I have not worked in a remote or async setting before.", "My experience has been in on-site internship roles where communication was in person."]) {
      expect(stillAllowed(essay, { origin: "draft", value }, context, facts), value).toBe(false);
      expect(stillAllowed(essay, { origin: "you", value }, context, facts)).toBe(true);
    }
  });

  it("drops a model's work status choice even before the menu is opened", () => {
    const q = { label: "Citizenship status", kind: "combobox" };
    expect(stillAllowed(q, { origin: "ai", value: "U.S. Permanent Resident" }, context, facts)).toBe(false);
    expect(stillAllowed({ label: "Affirmation", kind: "text" }, { origin: "ai", value: "Yes" }, context, facts)).toBe(false);
  });

  it("drops a rule's copy the rules no longer give, and one behind a follow-up not met", () => {
    const hit = (origin: string, typed?: true) => ({ id: "x", value: "UNC Wilmington", origin, typed });
    const unmet = { gate: "UNMET" as const };
    expect(followUpCondition('If you selected "other" above, please write your school below.')).toEqual({ on: "other" });
    expect(replayed(unmet, false, hit("rules"), true)).toBeNull();
    expect(replayed(unmet, true, hit("you"), true)).toBeNull();
    expect(replayed(unmet, true, hit("you", true), false)).not.toBeNull();
    expect(replayed(null, true, hit("rules"), false)).toBeNull();
    expect(replayed(null, true, hit("you"), false)).not.toBeNull();
    expect(replayed(null, true, hit("rules"), true)).not.toBeNull();
  });
});
