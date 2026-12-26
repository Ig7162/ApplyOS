import { describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller } from "./generic-filler";
import { classifyClick } from "./generic/clicks";
import { createFakeSite, type FakeSite } from "./generic/fake-page";
import type { FillerContext } from "./types";

const answers = buildCandidateAnswers(
  { schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
  {},
);
const ONE = "https://careers.example.test/apply";
const TWO = "https://careers.example.test/apply/2";
const REVIEW = "https://careers.example.test/apply/review";
const fast = { sleep: async () => undefined, pollMs: 5, formWaitMs: 10, settlePauseMs: 0, parsePauseMs: 0, fieldTimeoutMs: 200, optionWaitMs: 10 };

const first: FakeSite = {
  fields: [{ id: "g1", kind: "text", label: "First name", required: true }, { id: "q1", kind: "text", label: "Favorite team", required: true }],
  next: { text: "Next", to: TWO },
};
const second: FakeSite = {
  fields: [{ id: "g2", kind: "text", label: "Last name", required: true }, { id: "q2", kind: "text", label: "Favorite color", required: true }],
  next: { text: "Next", to: REVIEW },
};

async function run(sites: Record<string, FakeSite>) {
  const site = createFakeSite(sites);
  const events: Array<Record<string, unknown>> = [];
  const notes: string[] = [];
  const handoffs: Array<{ reason: string; detail: string; url: string }> = [];
  const ctx: FillerContext = {
    page: site.page, jobUrl: ONE, signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: null },
    log: (event, data) => void events.push({ event, ...data }),
    note: (label) => void notes.push(label),
  };
  for await (const step of createGenericFiller(fast).run(ctx)) {
    if (step.kind !== "NEEDS_HUMAN") continue;
    handoffs.push({ reason: step.reason, detail: step.detail ?? "", url: site.page.url() });
    if (step.reason === "FINAL_REVIEW" || handoffs.length > 3) break;
  }
  return { handoffs, events, notes };
}

describe("keep going, ask once", () => {
  it("goes past pages that let Next through and asks once, grouped by page", async () => {
    const { handoffs, events, notes } = await run({ [ONE]: first, [TWO]: second, [REVIEW]: { reviewPage: true } });
    expect(handoffs.map((h) => h.reason)).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(handoffs[0]?.url).toBe(REVIEW);
    expect(handoffs[0]?.detail).toContain("(2 on earlier pages)");
    expect(handoffs[0]?.detail).toContain("Page 1: Favorite team. Page 2: Favorite color.");
    expect(events.filter((e) => e.event === "agent.deferred").map((e) => e.count)).toEqual([1, 2]);
    expect(notes).toHaveLength(2);
  });

  it("asks on the page when the site rejects Next", async () => {
    const { handoffs, events } = await run({ [ONE]: { ...first, rejects: ["Favorite team is required"] } });
    expect(handoffs[0]).toMatchObject({ reason: "UNKNOWN_FIELD", url: ONE });
    expect(handoffs[0]?.detail).toContain("Needed: Favorite team.");
    expect(events.filter((e) => e.event === "agent.deferred")).toEqual([]);
  });

  it("asks before Next beside a button that sends the application", async () => {
    const { handoffs } = await run({ [ONE]: { ...first, buttons: [{ aid: "s1", text: "Submit application", type: "submit", inForm: true }] } });
    expect(handoffs[0]).toMatchObject({ reason: "UNKNOWN_FIELD", url: ONE });
  });
});

describe("the site's own way back", () => {
  const control = (text: string, over = {}) => ({ aid: "c", selector: "x", role: "button" as const, text, type: "button" as const, href: null, region: "main" as const, section: "", inForm: true, disabled: false, ...over });
  const ctx: Parameters<typeof classifyClick>[1] = { hasForm: true, entries: { experience: 0, education: 0 }, added: { experience: 0, education: 0 }, returning: { stepNames: ["My Information"] } };

  it("is a click only while returning, and never one that could submit", () => {
    expect(classifyClick(control("Back"), ctx)).toBe("back");
    expect(classifyClick(control("← Previous"), ctx)).toBe("back");
    expect(classifyClick(control("Back"), { ...ctx, returning: undefined })).toBeNull();
    expect(classifyClick(control("Back", { type: "submit" }), ctx)).toBeNull();
    expect(classifyClick(control("Back to jobs"), ctx)).toBeNull();
  });
});
