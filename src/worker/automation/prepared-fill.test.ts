import { describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { findPrepared, type PreparedAnswer } from "@/domain/prepared";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import type { FillerContext } from "./types";

const answers = buildCandidateAnswers(
  { schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "z@example.test", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
  {},
);
const specs: FakeFieldSpec[] = [
  { selector: "#first_name", label: "First Name *", kind: "text", required: true },
  { selector: "#q", label: "Which team would you like? *", kind: "select", required: true, options: ["Platform", "Growth"] },
];
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 60, optionWaitMs: 10, stuckGraceMs: 20 };

async function run(prepared: PreparedAnswer[], fields: FakeFieldSpec[] = specs) {
  const fake = createFakeGreenhousePage(fields);
  const entries: FillReportEntry[] = [];
  const reasons: string[] = [];
  const ctx: FillerContext = {
    page: fake.page, jobUrl: "https://job-boards.greenhouse.io/acme/jobs/1", signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "z@example.test", answers, resume: null },
    report: (e) => void entries.push(e),
    prepared: (q) => findPrepared(q, prepared),
  };
  for await (const step of createGreenhouseFiller(fast).run(ctx)) {
    if (step.kind !== "NEEDS_HUMAN") continue;
    reasons.push(step.reason);
    break;
  }
  return { fake, reasons };
}

const saved = (team: string): PreparedAnswer[] => [
  { labelKey: "first name", kind: "text", values: ["Zed"], origin: "you" },
  { labelKey: "which team would you like", kind: "select", values: [team], origin: "you" },
];

describe("a parked form's answers with the Greenhouse filler", () => {
  it("come before the rules and go straight to review", async () => {
    const r = await run(saved("Growth"));
    expect(r.fake.values.get("#first_name")).toBe("Zed");
    expect(r.fake.values.get("#q")).toBe("Growth");
    expect(r.reasons).toEqual(["FINAL_REVIEW"]);
  });

  it("give way to the rule's answer when one will not go in", async () => {
    const r = await run(saved("Growth"), specs.map((f) => (f.selector === "#first_name" ? { ...f, rejects: "Zed" } : f)));
    expect(r.fake.values.get("#first_name")).toBe("Zelda");
    expect(r.reasons).toEqual(["FINAL_REVIEW"]);
  });

  it("leave a choice the form no longer offers to the user", async () => {
    const r = await run(saved("Infra"));
    expect(r.reasons).toEqual(["UNKNOWN_FIELD"]);
    expect(r.fake.values.get("#q") ?? "").toBe("");
  });
});
