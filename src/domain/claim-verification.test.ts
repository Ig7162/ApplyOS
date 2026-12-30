import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { verifyClaims } from "./claim-verification";
import { buildSourceResume, resumeFactsSchema, workKey } from "./resume-facts";
import { lintTailoredResume } from "./resume-lint";
import { applyEdits, assembleTailored, parseTailorReply } from "./resume-tailor";

const SUPPORT = "Built a support system that reduced triage time 52%";
const API = "Containerized the application with Docker and added automated tests and a continuous integration pipeline";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Jane Doe", email: "jane@example.com", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [{ company: "Ohanafy", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: [SUPPORT] }],
  education: [],
  skills: [{ name: "Tools", keywords: ["Apex", "GitHub Actions", "Zustand"] }],
});
const facts = resumeFactsSchema.parse({
  work: [{ key: workKey(resume.work[0]!), technologies: ["Apex", "GitHub Actions"], impacts: [{ bullet: SUPPORT, impact: "used by 40 reps" }] }],
  projects: [{ name: "Task Manager API", technologies: ["Flask", "PostgreSQL", "Docker"], bullets: [{ text: API, impact: "" }] }],
});
const source = buildSourceResume(resume, facts);

const tailor = (work: string, project: string, skills = ["Apex"]) =>
  assembleTailored(
    source,
    parseTailorReply(
      JSON.stringify({
        experience: [{ id: "w0", bullets: [{ source: 0, text: work }] }],
        projects: [{ id: "p0", bullets: [{ source: 0, text: project }] }],
        skills: [{ name: "Tools", keywords: skills }],
      }),
    ),
  );
const check = (content: ReturnType<typeof tailor>) => verifyClaims(content, source, lintTailoredResume(content, source, "").issues);
const claim = (v: ReturnType<typeof check>, at: string, value: string) => v.bullets[at]!.claims.find((c) => c.value === value);

describe("claim verification", () => {
  it("says where each number and technology comes from", () => {
    const v = check(tailor(`${SUPPORT} for 40 reps`, "Containerized a Flask application with Docker, adding automated tests and a CI/CD pipeline on relational databases"));
    expect(v).toMatchObject({ allVerified: true, needsLook: 0, first: null });
    expect(claim(v, "w0:0", "52%")!.sources).toEqual([{ from: "bullet" }]);
    expect(claim(v, "w0:0", "40")!.sources).toEqual([{ from: "impact" }]);
    expect(claim(v, "p0:0", "Docker")!.sources).toEqual([{ from: "bullet" }, { from: "project" }]);
    expect(claim(v, "p0:0", "Flask")!.sources).toEqual([{ from: "project" }]);
    expect(claim(v, "p0:0", "CI/CD")!.sources).toEqual([{ from: "bullet" }]);
    expect(claim(v, "p0:0", "relational databases")!.sources).toEqual([{ from: "project", via: "PostgreSQL" }]);
  });

  it("is not all verified when every number is right and the meaning moved", () => {
    const v = check(tailor(`${SUPPORT}, letting customers resolve issues in production`, API));
    expect(v.bullets["w0:0"]!.says).toEqual(["customers resolve issues in production"]);
    expect(v).toMatchObject({ needsLook: 0, saysMore: 1, allVerified: false });
  });

  it("does not verify GitHub Actions on a Task Manager bullet, even without a lint report", () => {
    const content = tailor(SUPPORT, `${API} using GitHub Actions`);
    for (const v of [check(content), verifyClaims(content, source, [])]) {
      expect(v.bullets["p0:0"]!.status).not.toBe("verified");
      expect(claim(v, "p0:0", "GitHub Actions")!.sources).toEqual([]);
      expect(claim(v, "p0:0", "GitHub")).toBeUndefined();
      expect(v).toMatchObject({ allVerified: false, needsLook: 1, first: "p0:0" });
    }
    expect(check(content).bullets["p0:0"]!.status).toBe("fix");
  });

  it("does not verify tech on a support bullet whose source does not name it", () => {
    const content = tailor(`${SUPPORT} with Apex and Zustand`, API);
    for (const v of [check(content), verifyClaims(content, source, [])]) {
      expect(v.bullets["w0:0"]!.status).not.toBe("verified");
      expect(claim(v, "w0:0", "Apex")!.sources).toEqual([]);
      expect(claim(v, "w0:0", "Zustand")!.sources).toEqual([]);
      expect(v.needsLook).toBe(2);
    }
  });

  it("calls a claim the user typed their own wording", () => {
    const v = check(applyEdits(tailor(SUPPORT, API), { "w0:0": `${SUPPORT} across 7 teams with Apex` }));
    expect(v.bullets["w0:0"]!.status).toBe("yours");
    expect(v).toMatchObject({ allVerified: false, needsLook: 2, first: "w0:0" });
  });

  it("lets nothing back a bullet whose profile source changed", () => {
    const content = tailor(SUPPORT, API);
    const changed = { ...source, experience: [{ ...source.experience[0]!, bullets: [{ text: "Fixed 52% of bugs", impact: "" }] }] };
    const v = verifyClaims(content, changed, []);
    expect(v.bullets["w0:0"]).toMatchObject({ status: "check", sourceChanged: true });
    expect(claim(v, "w0:0", "52%")!.sources).toEqual([]);
  });

  it("counts a skills error and points at it first", () => {
    const content = tailor(SUPPORT, API);
    content.skills[0]!.keywords.push("Kubernetes");
    expect(check(content)).toMatchObject({ allVerified: false, needsLook: 1, first: "general" });
  });
});
