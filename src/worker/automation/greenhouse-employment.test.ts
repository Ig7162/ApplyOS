import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import type { FillerContext, StepResult } from "./types";

const LYFT = "Please enter your relevant employment and military service above using the + Add Another Employment link.";

const resumeData = (work: ResumeData["work"]): ResumeData => ({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda.q@example.test", location: { country: "US" }, links: [] },
  work, education: [], skills: [], certifications: [], projects: [],
});
const WORK: ResumeData["work"] = [
  { company: "Globex", title: "Engineer", startDate: "2026-01", endDate: null, highlights: [] },
  { company: "Acme", title: "Intern", startDate: "2025-06", endDate: "2025-08", highlights: [] },
];

const entry = (i: number): FakeFieldSpec[] => [
  { selector: `#company-name-${i}`, label: "Company name*", kind: "text", required: true },
  { selector: `#title-${i}`, label: "Title*", kind: "text", required: true },
  { selector: `#start-date-month-${i}`, label: "Start date month*", kind: "combobox", required: true, menu: ["January", "June", "August"] },
  { selector: `#start-date-year-${i}`, label: "Start date year*", kind: "text", required: true },
  { selector: `#end-date-month-${i}`, label: "End date month*", kind: "combobox", required: true, menu: ["January", "June", "August"] },
  { selector: `#end-date-year-${i}`, label: "End date year*", kind: "text", required: true },
  { selector: `#current-role-${i}_1`, label: "Current role", kind: "checkbox", required: false },
];
const instruction: FakeFieldSpec = { selector: "#question_1", label: LYFT, kind: "combobox", required: true, menu: ["Yes", "No"] };

const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 60, optionWaitMs: 10, stuckGraceMs: 20 };

async function run(work: ResumeData["work"], opts: { add?: boolean; specs?: FakeFieldSpec[] } = {}) {
  const fake = createFakeGreenhousePage(opts.specs ?? [...entry(0), instruction]);
  if (opts.add !== false) fake.state.addEmployment = (press) => entry(press);
  const report: FillReportEntry[] = [];
  const answers = buildCandidateAnswers(resumeData(work), {});
  const ctx: FillerContext = {
    page: fake.page, jobUrl: "https://job-boards.greenhouse.io/acme/jobs/1", signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda.q@example.test", answers, resume: null },
    log: () => undefined, report: (e) => void report.push(e),
  };
  const handoffs: string[] = [];
  const gen = createGreenhouseFiller(fast).run(ctx);
  for (let r = await gen.next(); !r.done; r = await gen.next()) {
    const step: StepResult = r.value;
    if (step.kind !== "NEEDS_HUMAN") continue;
    handoffs.push(step.reason);
    break;
  }
  const said = (label: string) => report.find((e) => e.label === label);
  return { fake, report, handoffs, said };
}

describe("Greenhouse employment section", () => {
  it("adds every saved job through Add another and writes only what it holds", async () => {
    const { fake, handoffs, said } = await run(WORK);
    expect(fake.state.addPresses).toBe(1);
    expect(fake.values.get("#company-name-0")).toBe("Globex");
    expect(fake.values.get("#title-0")).toBe("Engineer");
    expect(fake.picked.get("#start-date-month-0")).toBe("January");
    expect(fake.values.get("#start-date-year-0")).toBe("2026");
    expect(fake.checked.has("#current-role-0_1")).toBe(true);
    // The current job has no end date.
    expect(fake.values.get("#end-date-year-0")).toBe("");
    expect(fake.values.get("#company-name-1")).toBe("Acme");
    expect(fake.picked.get("#end-date-month-1")).toBe("August");
    expect(fake.values.get("#end-date-year-1")).toBe("2025");
    expect(fake.checked.has("#current-role-1_1")).toBe(false);
    expect(fake.picked.get("#question_1")).toBe("Yes");
    expect(said(LYFT)).toMatchObject({ outcome: "FILLED", flag: "check" });
    expect(said("Company name* (Work Experience 2)")).toMatchObject({ outcome: "FILLED", value: "Acme" });
    expect(handoffs).toEqual(["FINAL_REVIEW"]);
    expect(fake.actions.some((a) => /remove|delete/i.test(a.selector))).toBe(false);
  });

  it("without a history adds nothing and leaves the question to the user", async () => {
    const { fake, handoffs, said } = await run([]);
    expect(fake.state.addPresses).toBe(0);
    expect(fake.picked.get("#question_1")).toBeUndefined();
    expect(said(LYFT)).toMatchObject({ outcome: "NEEDS_YOU" });
    expect(handoffs).toEqual(["UNKNOWN_FIELD"]);
  });

  it("leaves the question to the user when not every job could be added", async () => {
    const { fake, said } = await run(WORK, { add: false });
    expect(fake.values.get("#company-name-0")).toBe("Globex");
    expect(said(LYFT)).toMatchObject({ outcome: "NEEDS_YOU" });
  });

  it("never touches a section that already holds something", async () => {
    const specs = [...entry(0), instruction];
    specs[0] = { ...specs[0]!, initialValue: "Initech" };
    specs[0].alwaysLost = false;
    const fake = await run(WORK, { specs });
    expect(fake.fake.state.addPresses).toBe(0);
    expect(fake.fake.values.get("#title-0")).toBe("");
  });
});
