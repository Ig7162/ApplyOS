import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildSourceResume, EMPTY_RESUME_FACTS } from "./resume-facts";
import { lintTailoredResume, numbersIn } from "./resume-lint";
import { suggestTechnologies } from "./resume-suggest";
import { assembleTailored, buildTailorMessages, parseTailorReply } from "./resume-tailor";
import { sampleReply } from "./resume-test-data";

const CI = "Cut end-to-end CI test time 52% (39.8 → 19.0 min, 2.1× faster) on a 217-test suite with Playwright and GitHub Actions";
const GAPS = "Closed 75 of 78 test-coverage gaps (96%) across 90+ audited tickets with Playwright and Jira";

function run(bullet: string, rewrite: string) {
  const resume = resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Jane Doe", email: "jane@example.com", location: { country: "US" }, links: [] },
    work: [{ company: "Acme", title: "Intern", startDate: "2026-06", endDate: null, highlights: [bullet] }],
    education: [],
    skills: [],
  });
  const source = buildSourceResume(resume, EMPTY_RESUME_FACTS);
  const tailored = assembleTailored(source, parseTailorReply(sampleReply(rewrite, [])));
  return { source, tailored, issues: lintTailoredResume(tailored, source, "Playwright CI").issues };
}

describe("numbers already in a bullet", () => {
  it("reads every form", () => {
    expect(numbersIn(CI)).toEqual(["52%", "39.8", "19", "2.1", "217"]);
    expect(numbersIn(GAPS)).toEqual(["75", "78", "96%", "90"]);
    expect(numbersIn("×2.1 faster")).toEqual(["2.1"]);
    expect(numbersIn("39.8->19.0")).toEqual(["39.8", "19"]);
  });

  it.each([
    [CI, CI],
    [CI, "Reduced CI test time 52% (39.8 to 19 min, 2.1x faster) across 217 tests using Playwright and GitHub Actions"],
    [GAPS, GAPS],
    [GAPS, "Closed 75 of 78 coverage gaps (96%) from 90+ audited Jira tickets with Playwright"],
  ])("raises no finding at all, so automatic use is not blocked", (from, to) => {
    expect(run(from, to).issues).toEqual([]);
  });

  it("keeps the candidate's wording when a rewrite drops every number", () => {
    const { tailored, issues } = run(GAPS, "Closed test-coverage gaps across audited Jira tickets with Playwright");
    expect(tailored.experience[0].bullets[0].text).toBe(GAPS);
    expect(issues).toEqual([]);
  });

  it("still rejects a number the bullet does not have", () => {
    expect(run(CI, CI.replace("52%", "80%")).issues.map((i) => i.code)).toContain("unsupported_number");
    expect(run(CI, CI.replace("2.1×", "×10")).issues.map((i) => i.code)).toContain("unsupported_number");
  });

  it("sends the numbers to the model unchanged", () => {
    const { source } = run(CI, CI);
    const prompt = buildTailorMessages(source, { company: "A", title: "B", posting: "p" })[1].content;
    expect(prompt).toContain("52% (39.8 → 19.0 min, 2.1× faster) on a 217-test suite");
  });
});

describe("suggesting technologies from bullets", () => {
  it("finds technologies, spelled as written", () => {
    expect(suggestTechnologies(["Built LWC and Apex on Salesforce, tested with Jest", "Ran Playwright in GitHub Actions; tracked in Jira and Datadog"])).toEqual([
      "LWC", "Apex", "Salesforce", "Jest", "Playwright", "GitHub Actions", "Jira", "Datadog",
    ]);
  });
  it("keeps C, C++, C# and Go strict and skips practices and ordinary words", () => {
    expect(suggestTechnologies(["Wrote C++ and C# services"])).toEqual(["C++", "C#"]);
    expect(suggestTechnologies(["Supported a go-live and express a lambda to react in a swift way for CI/CD unit tests"])).toEqual([]);
    expect(suggestTechnologies(["Built workers in Go and C"])).toEqual(["Go", "C"]);
  });
  it("leaves out what is already listed, under any spelling", () => {
    expect(suggestTechnologies(["Built LWC with Jest"], ["Lightning Web Components"])).toEqual(["Jest"]);
  });
});
