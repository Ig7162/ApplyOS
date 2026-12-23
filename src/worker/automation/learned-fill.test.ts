import { describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { applyRecheck, openToUser } from "@/domain/fill-recheck";
import { collectLearned, type CapturedAnswer, type LearnedAnswer } from "@/domain/learned-answers";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import type { FillerContext } from "./types";

const answers = buildCandidateAnswers(
  { schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "z@example.test", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
  {},
);
const specs = (): FakeFieldSpec[] => [
  { selector: "#first_name", label: "First Name *", kind: "text", required: true },
  { selector: "#q", label: "Which team would you like? *", kind: "select", required: true, options: ["Platform", "Growth"] },
];
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 60, optionWaitMs: 10, stuckGraceMs: 20 };

/** One run up to the final review. `onUnknown` plays the user at the "needs you" handoff. */
async function run(learned: LearnedAnswer[], onUnknown?: (fake: ReturnType<typeof createFakeGreenhousePage>) => Promise<void>) {
  const fake = createFakeGreenhousePage(specs());
  const entries: FillReportEntry[] = [];
  const used: string[] = [];
  const reasons: string[] = [];
  const filler = createGreenhouseFiller(fast);
  const ctx: FillerContext = {
    page: fake.page, jobUrl: "https://job-boards.greenhouse.io/acme/jobs/1", signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "z@example.test", answers, resume: null },
    report: (e) => void entries.push(e),
    learned: { answers: learned, used: (id) => void used.push(id) },
  };
  for await (const step of filler.run(ctx)) {
    if (step.kind !== "NEEDS_HUMAN") continue;
    reasons.push(step.reason);
    if (step.reason === "FINAL_REVIEW") break;
    await onUnknown?.(fake);
  }
  return { fake, entries, used, reasons, filler };
}

describe("learned answers with the Greenhouse filler", () => {
  it("captures what the user picked, then fills it on the next run", async () => {
    const captured = new Map<string, CapturedAnswer>();
    let fakeValue = "";
    const first = await run([], async (fake) => {
      fake.humanFills("#q", "Growth");
      fakeValue = fake.values.get("#q") ?? "";
    });
    expect(first.reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(fakeValue).toBe("Growth");

    // What the worker does with a read-only recheck (the fake page has no in-page value reader).
    const read = (await first.filler.recheck?.(first.fake.page, "")) ?? [];
    const fields = read.map((f) => (f.label.startsWith("Which team") ? { ...f, value: "Growth" } : f));
    const after = applyRecheck(first.entries, fields).entries;
    collectLearned(captured, new Set(after.filter(openToUser).map((e) => e.label)), fields);
    expect([...captured.values()]).toMatchObject([{ kind: "select", values: ["Growth"], optionsSeen: ["Platform", "Growth"] }]);

    const second = await run([...captured.values()].map((c) => ({ ...c, id: "one" })));
    expect(second.reasons).toEqual(["FINAL_REVIEW"]);
    expect(second.fake.values.get("#q")).toBe("Growth");
    expect(second.used).toEqual(["one"]);
    expect(second.entries.find((e) => e.label.startsWith("Which team"))).toMatchObject({ outcome: "FILLED", source: "past_answer", value: "Growth" });
  });
});
