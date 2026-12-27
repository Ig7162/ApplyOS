import { describe, expect, it } from "vitest";
import { commonAnswersSchema, type ResumeData } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import type { FillerContext } from "./types";

const resume: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Jane Doe", email: "jane@example.test", phone: "910-555-0100", location: { country: "US" }, links: [{ label: "LinkedIn", url: "https://linkedin.com/in/jd" }] },
  work: [], education: [], skills: [], certifications: [], projects: [],
};

async function run(parent: "Yes" | "No", child: Partial<FakeFieldSpec> = {}) {
  const specs: FakeFieldSpec[] = [
    { selector: "#q1", label: "Will you now or in the future require sponsorship?", kind: "select", required: true, options: ["Yes", "No"] },
    { selector: "#q2", label: "If yes, what is your LinkedIn profile?", kind: "text", required: false, ...child },
  ];
  const fake = createFakeGreenhousePage(specs);
  const reports: FillReportEntry[] = [];
  const answers = buildCandidateAnswers(resume, { requiresSponsorship: parent === "Yes" }, commonAnswersSchema.parse({ needsSponsorshipNow: parent === "Yes", needsSponsorshipFuture: parent === "Yes" }));
  const ctx: FillerContext = {
    page: fake.page, jobUrl: "https://job-boards.greenhouse.io/acme/jobs/1", signal: new AbortController().signal,
    profile: { fullName: "Jane Doe", email: "jane@example.test", answers, resume: null },
    log: () => undefined, report: (e) => void reports.push(e),
  };
  const gen = createGreenhouseFiller({ formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 60, optionWaitMs: 10, stuckGraceMs: 20 }).run(ctx);
  for (let r = await gen.next(); !r.done; r = await gen.next()) if (r.value.kind === "NEEDS_HUMAN") break;
  return { fake, entry: reports.find((e) => e.label.startsWith("If yes")) };
}

describe("a follow-up in a real fill", () => {
  it("is skipped with a reason when the answer above does not call for it", async () => {
    const { fake, entry } = await run("No");
    expect(fake.values.get("#q2") ?? "").toBe("");
    expect(entry).toMatchObject({ outcome: "SKIPPED", note: "Skipped: doesn't apply, you answered No above" });
  });

  it("is the user's when required but not called for", async () => {
    const { fake, entry } = await run("No", { required: true });
    expect(fake.values.get("#q2") ?? "").toBe("");
    expect(entry?.outcome).toBe("NEEDS_YOU");
  });

  it("is answered by a rule for its own question once the condition is met", async () => {
    const { fake } = await run("Yes");
    expect(fake.values.get("#q2")).toBe("https://linkedin.com/in/jd");
  });
});
