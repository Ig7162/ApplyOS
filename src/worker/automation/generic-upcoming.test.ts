import { describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { LearnedAnswer } from "@/domain/learned-answers";
import { createGenericFiller } from "./generic-filler";
import { createFakeSite } from "./generic/fake-page";
import type { FillerContext } from "./types";

const answers = buildCandidateAnswers(
  { schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
  {},
);
const FORM = "https://careers.example.test/apply";
const DONE = "https://careers.example.test/review";
const fast = { sleep: async () => undefined, pollMs: 5, formWaitMs: 10, settlePauseMs: 0, parsePauseMs: 0, fieldTimeoutMs: 200, optionWaitMs: 10 };

async function run(saved: LearnedAnswer[]) {
  const site = createFakeSite(
    { [FORM]: { fields: [
      { id: "g1", kind: "text", label: "First name", required: true },
      { id: "q1", kind: "text", label: "Favorite team", required: true },
    ], next: { text: "Next", to: DONE }, ...(saved.length === 0 ? { rejects: ["Favorite team is required"] } : {}) }, [DONE]: { reviewPage: true } },
  );
  let reloads = 0;
  const reasons: string[] = [];
  const details: string[] = [];
  const ctx: FillerContext = {
    page: site.page, jobUrl: FORM, signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: null },
    // Nothing was saved when the run started; the user answered in the panel afterwards.
    learned: { answers: [], used: () => undefined, reload: async () => ((reloads += 1), saved) },
    upcoming: async () => ["favorite team", "shirt size"],
  };
  for await (const step of createGenericFiller(fast).run(ctx)) {
    if (step.kind !== "NEEDS_HUMAN") continue;
    reasons.push(step.reason);
    details.push(step.detail ?? "");
    break;
  }
  return { reasons, details, reloads };
}

describe("generic filler: answers saved during the run", () => {
  it("uses them without a handoff", async () => {
    const out = await run([{ id: "1", labelKey: "favorite team", kind: "text", values: ["Growth"] }]);
    expect(out.reasons).toEqual(["FINAL_REVIEW"]);
    expect(out.reloads).toBe(1);
  });

  it("otherwise lists what is needed and what is still to come", async () => {
    const out = await run([]);
    expect(out.reasons).toEqual(["UNKNOWN_FIELD"]);
    expect(out.details[0]).toContain("Needed: Favorite team.");
    expect(out.details[0]).toContain("1 more expected on later pages.");
    expect(out.reloads).toBe(1);
  });
});
