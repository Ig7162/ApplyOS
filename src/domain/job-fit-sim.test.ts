import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildSourceResume, resumeFactsSchema, workKey } from "./resume-facts";
import { requirements, simResumeFromSource, simulateFit, skimPath, type FitItemId, type FitSim, type FitSimInput } from "./job-fit-sim";

interface Options {
  highlights?: string[];
  older?: string[];
  skills?: string[];
  projects?: { name: string; highlights: string[] }[];
  impact?: string;
}

function source(o: Options = {}) {
  const resume = resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Jane Doe", email: "jane@example.com", location: { country: "US" } },
    work: [
      { company: "Ohana", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: o.highlights ?? ["Built Playwright tests in TypeScript covering 40 flows", "Automated releases with GitHub Actions, saving 2 hours a week"] },
      ...(o.older ? [{ company: "Cafe", title: "Developer", startDate: "2024-01", endDate: "2024-03", highlights: o.older }] : []),
    ],
    education: [{ institution: "UNCW", degree: "BS", field: "Computer Science" }],
    skills: [{ name: "Languages", keywords: o.skills ?? ["TypeScript", "Playwright"] }],
    projects: o.projects ?? [],
  });
  const facts = resumeFactsSchema.parse(
    o.impact ? { work: [{ key: workKey(resume.work[0]!), impacts: [{ bullet: resume.work[0]!.highlights[0], impact: o.impact }] }] } : {},
  );
  return buildSourceResume(resume, facts);
}

function run(posting: string, o: Options = {}, patch: Partial<FitSimInput> = {}): FitSim {
  const evidence = source(o);
  return simulateFit({
    resume: simResumeFromSource(evidence),
    evidence,
    posting,
    title: "Software Engineer",
    company: "Acme",
    experienceMonths: 7,
    needsSponsorship: false,
    willingToRelocate: false,
    cities: ["Raleigh"],
    ...patch,
  });
}
const status = (sim: FitSim, id: FitItemId) => sim.items.find((i) => i.id === id)?.status;

describe("rubric", () => {
  it("passes a strong match", () => {
    const sim = run("Requirements\nTypeScript and Playwright experience. Raleigh, NC.");
    expect(sim.items.map((i) => i.status)).toEqual(sim.items.map(() => "pass"));
    expect(sim.items).toHaveLength(8);
    expect(sim.gaps).toEqual([]);
  });

  it("flags a weak match", () => {
    const sim = run(
      "Requirements\nKubernetes, Java, Terraform. 5+ years of professional experience. Onsite in Austin. We do not sponsor visas.",
      { highlights: ["Worked on internal tools"], skills: [] },
      { title: "Senior Data Scientist", needsSponsorship: true },
    );
    for (const id of ["title", "skills", "years", "authorization", "impact", "coverage", "readability"] as const) expect(status(sim, id)).toBe("fail");
    expect(status(sim, "location")).toBe("warn");
  });

  it("reports a missing must-have as a gap and never as a fix", () => {
    const sim = run("Requirements\nTypeScript and Kubernetes.\nNice to have\nRust");
    expect(status(sim, "skills")).toBe("fail");
    expect(sim.gaps).toEqual([{ name: "Kubernetes", preferred: false }, { name: "Rust", preferred: true }]);
    expect(sim.fix.text).not.toMatch(/add "?(Kubernetes|Rust)/i);
  });

  it("compares years with the posting", () => {
    expect(status(run("3+ years of experience with TypeScript"), "years")).toBe("fail");
    expect(status(run("1+ years of experience with TypeScript"), "years")).toBe("warn");
    expect(status(run("3+ years of experience"), "years")).toBe("fail");
    expect(status(run("3+ years of experience", {}, { experienceMonths: 40 }), "years")).toBe("pass");
  });

  it("treats a choice of technologies as one ask", () => {
    expect(requirements("Experience with Java, Python or TypeScript.", "")).toEqual([{ names: ["Java", "Python", "TypeScript"], preferred: false }]);
    expect(requirements("Python and SQL required.", "")).toHaveLength(2);
    expect(run("Experience with Java or TypeScript.").gaps).toEqual([]);
  });

  it("does not count the employer's name", () => {
    expect(requirements("Join Salesforce. TypeScript required.", "Salesforce").map((r) => r.names)).toEqual([["TypeScript"]]);
  });
});

describe("skim path", () => {
  it("keeps the name, education, each role's first two bullets and the skills line", () => {
    const skim = skimPath(simResumeFromSource(source({ highlights: ["Built one", "Built two", "Built three"], older: ["Built old"], projects: [{ name: "Tasks", highlights: ["Built a REST API"] }] })));
    expect(skim.map((l) => l.kind)).toEqual(["name", "education", "role", "bullet", "bullet", "role", "bullet", "skills"]);
    expect(skim.map((l) => l.text).join("\n")).not.toMatch(/three|REST API/);
  });

  it("takes away only what those lines say", () => {
    const sim = run("Kafka required.", { highlights: ["Built a UI", "Built docs", "Built Kafka consumers"] });
    expect(sim.takeaway.join(" ")).toContain("Asked for but not noticed: Kafka");
    expect(sim.takeaway.find((t) => t.startsWith("Technologies noticed"))).not.toContain("Kafka");
  });
});

describe("the one fix", () => {
  it("moves a buried bullet up", () => {
    const sim = run("Kafka required.", { highlights: ["Built a UI", "Built docs", "Built Kafka consumers"] });
    expect(sim.fix).toMatchObject({ kind: "move_bullet", term: "Kafka" });
    expect(sim.fix.text).toContain("top of Ohana");
  });

  it("surfaces a skill a project shows", () => {
    const sim = run("REST APIs required.", { projects: [{ name: "Task Manager", highlights: ["Designed REST APIs for tasks"] }] });
    expect(sim.fix).toMatchObject({ kind: "add_skill", term: "REST APIs" });
    expect(sim.fix.text).toContain("Task Manager");
  });

  it("uses the posting's words only when something implies them", () => {
    const sim = run("Test automation and CI/CD required.");
    expect(sim.fix.kind).toBe("add_skill");
    expect(sim.fix.text).toMatch(/shows (Playwright|GitHub Actions)/);
  });

  it("leads with a measured bullet, then with a recorded result", () => {
    expect(run("Great team.", { highlights: ["Built a UI", "Cut load time by 30%"] }).fix.kind).toBe("lead_with_number");
    const recorded = run("Great team.", { highlights: ["Built a UI"], impact: "used by 200 people" });
    expect(recorded.fix.kind).toBe("record_number");
    expect(recorded.fix.text).toContain("200");
  });

  it("asks for a number without supplying one", () => {
    const fix = run("Great team.", { highlights: ["Built a UI"] }).fix;
    expect(fix.kind).toBe("ask_number");
    expect(fix.text.replace("Built a UI", "")).not.toMatch(/\d/);
  });

  it("names a gap honestly when nothing else is left", () => {
    const fix = run("Kubernetes required.", { highlights: ["Built 3 services"] }).fix;
    expect(fix.kind).toBe("gap");
    expect(fix.text).toContain("don't add it");
  });

  it("never proposes a term the data does not show", () => {
    const posting = "Requirements\nKubernetes, Java, Terraform, AWS, GraphQL, Kafka, React, microservices, machine learning, SQL.";
    for (const o of [{}, { highlights: ["Worked on things"], skills: [] }, { older: ["Built 1 app", "x", "Built more"] }]) {
      const fix = run(posting, o).fix;
      expect(fix.term).toBeUndefined();
      expect(["add_skill", "move_bullet"]).not.toContain(fix.kind);
    }
  });

  it("does not treat an employer name as a skill", () => {
    const evidence = source();
    evidence.experience[0]!.company = "Salesforce";
    const sim = simulateFit({
      resume: simResumeFromSource(evidence), evidence, posting: "Salesforce required.", title: null, company: "Acme",
      experienceMonths: 7, needsSponsorship: false, willingToRelocate: false, cities: [],
    });
    expect(sim.gaps.map((g) => g.name)).toEqual(["Salesforce"]);
  });
});
