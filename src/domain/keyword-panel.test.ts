import { describe, expect, it } from "vitest";
import { keywordPanel } from "./keyword-panel";
import { lintTailoredResume } from "./resume-lint";
import { sampleReply, sampleSource } from "./resume-test-data";
import { addSkill, assembleTailored, parseTailorReply } from "./resume-tailor";

const source = sampleSource();
const posting = "We need CI/CD, Playwright, TypeScript and Kubernetes.";
const content = assembleTailored(source, parseTailorReply(sampleReply("Automated browser checks from 20 to 8 min", [])));
const bare = { ...content, skills: [] };

describe("keyword panel", () => {
  const report = lintTailoredResume(bare, source, posting);
  const panel = keywordPanel(bare, source, report.keywords);
  const usable = (name: string) => panel.usable.find((k) => k.keyword === name);

  it("separates used, supported-but-unused and missing keywords", () => {
    expect(panel.missing).toEqual(["Kubernetes"]);
    expect(panel.usable.map((k) => k.keyword).sort()).toEqual(["CI/CD", "Playwright", "TypeScript"]);
  });
  it("offers only bullets of the job whose own data shows the keyword", () => {
    expect(usable("Playwright")?.bullets).toEqual(["w0:0"]);
    // Listed under skills only: no job claims it.
    expect(usable("TypeScript")?.bullets).toEqual([]);
  });
  it("adds a supported keyword to the skills list once", () => {
    const added = addSkill(bare, "TypeScript");
    expect(added.skills.flatMap((s) => s.keywords)).toEqual(["TypeScript"]);
    expect(addSkill(added, "typescript")).toBe(added);
    expect(keywordPanel(added, source, lintTailoredResume(added, source, posting).keywords).used).toContain("TypeScript");
  });
});
