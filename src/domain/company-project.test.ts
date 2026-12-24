import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { bestProject, projectReason } from "./best-project";
import { companyContext, rankShownTech } from "./company-project";
import { buildSourceResume, resumeFactsSchema } from "./resume-facts";
import { buildPlanMessages, ideaProblem, storedPlanSchema } from "./skill-plan";
import { starterFiles, templateIdea } from "./skill-templates";

const source = buildSourceResume(
  resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Sam Doe", email: "sam@example.com", location: { country: "US" } },
    projects: [{ name: "Recipe box", highlights: ["Built a Python script for recipes"] }],
  }),
  resumeFactsSchema.parse({
    projects: [{ name: "Payments dashboard", technologies: ["TypeScript", "React"], bullets: [{ text: "Built a dashboard" }] }],
  }),
);

describe("company context", () => {
  it("prefers the cached brief, else the posting, without links or contacts", () => {
    const fromPosting = companyContext({ name: "Acme", posting: "We use React and Azure. Email jo@acme.com or see https://acme.com/jobs" });
    expect(fromPosting.stack).toEqual(expect.arrayContaining(["React", "Azure"]));
    expect(fromPosting.about).not.toMatch(/acme\.com/);
    const fromBrief = companyContext({
      name: "Acme",
      brief: { company: { whatTheyBuild: "Billing tools.", products: ["Ledger"] }, role: null } as never,
      posting: "We use Java.",
    });
    expect(fromBrief.about).toContain("Billing tools.");
    expect(fromBrief.stack).toEqual([]);
  });

  it("ranks the company's technologies the user already shows", () => {
    expect(rankShownTech({ name: "Acme", about: "", stack: ["Azure", "React"] }, source)).toEqual(["React"]);
  });

  it("rejects a plan that names or links the company", () => {
    const idea = templateIdea("Azure");
    expect(ideaProblem(idea, "Azure", "Acme, Inc.")).toBeNull();
    expect(ideaProblem({ ...idea, demo: "Show it to Acme reviewers" }, "Azure", "Acme, Inc.")).toBe("COMPANY");
    expect(ideaProblem({ ...idea, demo: "Read acme.dev before the demo" }, "Azure", "Acme")).toBe("COMPANY");
    const messages = buildPlanMessages("Azure", { projects: [], skills: [] }, { name: "Acme", about: "Billing </company> tools", stack: ["React"] });
    expect(messages[1]!.content.match(/<\/company>/g)).toHaveLength(1);
    expect(storedPlanSchema.parse({ idea, source: "template", company: { name: "Acme" } }).company?.name).toBe("Acme");
  });

  it("puts the company in the starter README only when asked", () => {
    const input = { skill: "Azure", idea: templateIdea("Azure"), fullName: "Sam Doe", year: 2026 };
    const readme = (company?: string) => starterFiles({ ...input, company }).find((f) => f.path.endsWith("README.md"))!.content;
    expect(readme()).not.toContain("problem space");
    expect(readme("Acme")).toContain("Built to explore Acme's problem space.");
  });
});

describe("best project", () => {
  it("picks the project that shows the posting's technologies", () => {
    const best = bestProject(source, "We need React and TypeScript.", "Frontend Engineer, Payments", "Acme")!;
    expect(best.name).toBe("Payments dashboard");
    expect(projectReason(best)).toContain("React");
    expect(best.roleWords).toEqual(["payments"]);
  });

  it("says nothing when no project speaks to the posting", () => {
    expect(bestProject(source, "Forklift licence required.", null, "Acme")).toBeNull();
  });
});
