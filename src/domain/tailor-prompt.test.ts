import { describe, expect, it } from "vitest";
import { buildSourceResume, resumeFactsSchema } from "./resume-facts";
import { sampleResume } from "./resume-test-data";
import { buildTailorPrompt, PROMPT_BULLETS_PER_ENTRY, PROMPT_PROJECTS, relevantPosting, tailorMaxTokens } from "./resume-tailor";

const bullets = (n: number) => Array.from({ length: n }, (_, i) => ({ text: i === n - 1 ? "Built Playwright tests" : `Organised event number ${i}`, impact: "" }));
const facts = resumeFactsSchema.parse({
  projects: [
    ...Array.from({ length: 4 }, (_, i) => ({ name: `Garden ${i}`, technologies: [], bullets: bullets(1).map(() => ({ text: `Planted beds ${i}`, impact: "" })) })),
    { name: "Runner", technologies: ["Playwright"], bullets: bullets(10) },
  ],
});
const source = buildSourceResume(sampleResume, facts);

describe("tailoring prompt size", () => {
  it("sends the most relevant projects and bullets, keeping their source numbers", () => {
    const sent = buildTailorPrompt(source, { company: "Acme", title: "Engineer", posting: "Playwright experience required." }).messages[1]!.content;
    const candidate = JSON.parse(/<candidate>(.*)<\/candidate>/.exec(sent)![1]!) as { projects: { name: string; bullets: { source: number }[] }[] };
    expect(candidate.projects).toHaveLength(PROMPT_PROJECTS);
    const runner = candidate.projects.find((p) => p.name === "Runner")!;
    expect(runner.bullets).toHaveLength(PROMPT_BULLETS_PER_ENTRY);
    expect(runner.bullets.at(-1)!.source).toBe(9);
  });
  it("cuts a long posting to the part that matters and drops links", () => {
    const menu = Array.from({ length: 300 }, (_, i) => `[About us page ${i} and more words](https://acme.example/about/${i})`).join("\n\n");
    const out = relevantPosting(`${menu}\n\nRequirements: TypeScript and Playwright.`);
    expect(out.length).toBeLessThanOrEqual(4000);
    expect(out).toContain("Requirements: TypeScript");
    expect(out).not.toContain("https://");
  });
  it("sizes the reply to the work", () => {
    expect(tailorMaxTokens(2)).toBe(1800);
    expect(tailorMaxTokens(20)).toBe(2300);
    expect(tailorMaxTokens(500)).toBe(3500);
  });
});
