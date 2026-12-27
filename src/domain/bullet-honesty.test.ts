import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { checkRewrite } from "./bullet-rewrite";
import { looksLikePosting } from "./job-posting";
import { keywordPanel } from "./keyword-panel";
import { buildSourceResume, resumeFactsSchema, workKey } from "./resume-facts";
import { hasErrors, lintTailoredResume } from "./resume-lint";
import { assembleTailored, buildTailorPrompt, parseTailorReply } from "./resume-tailor";

const SUPPORT = "Built a support system that reduced triage time 52% (39.8 → 19.0 min), 2.1× faster, backed by a 217-test suite";
const API = "Containerized the application with Docker and added automated tests and a continuous integration pipeline";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Jane Doe", email: "jane@example.com", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [{ company: "Ohanafy", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: [SUPPORT] }],
  education: [],
  skills: [{ name: "Tools", keywords: ["Apex", "Playwright", "Jira", "GitHub Actions", "Zustand"] }],
});
const facts = resumeFactsSchema.parse({
  work: [{ key: workKey(resume.work[0]!), technologies: ["Apex", "Playwright", "Jira", "GitHub Actions"], impacts: [] }],
  projects: [{ name: "Task Manager API", technologies: ["Python", "Flask", "React", "PostgreSQL", "Docker"], bullets: [{ text: API, impact: "" }] }],
});
const source = buildSourceResume(resume, facts);

const tailor = (work: string, project: string) =>
  assembleTailored(
    source,
    parseTailorReply(
      JSON.stringify({
        experience: [{ id: "w0", bullets: [{ source: 0, text: work }] }],
        projects: [{ id: "p0", bullets: [{ source: 0, text: project }] }],
        skills: [{ name: "Tools", keywords: ["Apex", "GitHub Actions"] }],
      }),
    ),
  );
const errorsAt = (content: ReturnType<typeof tailor>, at: string) =>
  lintTailoredResume(content, source, "").issues.filter((i) => i.at === at && i.severity === "error").map((i) => i.message);

describe("a technology belongs to the bullet that shows it", () => {
  it("rejects GitHub Actions on a project whose own list does not have it", () => {
    const out = tailor(SUPPORT, `${API} using GitHub Actions`);
    expect(errorsAt(out, "p0:0")).toEqual([expect.stringContaining('"GitHub Actions" is not shown for this bullet')]);
  });

  it("rejects the job's technology list attributed to one bullet", () => {
    const out = tailor(`Built, using Apex, Playwright, Jira and GitHub Actions, a support system that reduced triage time 52% (39.8 → 19.0 min), 2.1× faster, backed by a 217-test suite`, API);
    const messages = errorsAt(out, "w0:0").join("\n");
    for (const name of ["Apex", "Playwright", "Jira", "GitHub Actions"]) expect(messages).toContain(`"${name}"`);
  });

  it("covers listed names the vocabulary does not know", () => {
    expect(errorsAt(tailor(SUPPORT, `${API} with Zustand`), "p0:0")).toEqual([expect.stringContaining("Zustand")]);
  });

  it("accepts the project's own list and what the bullet implies, and leaves the skills section global", () => {
    const out = tailor(SUPPORT, "Containerized the Flask and React application with Docker, adding automated tests and a CI/CD pipeline");
    expect(hasErrors(lintTailoredResume(out, source, ""))).toBe(false);
    expect(out.skills[0]!.keywords).toContain("GitHub Actions");
  });

  it("applies the same rule to a one-bullet rewrite and to keyword placement", () => {
    const content = tailor(SUPPORT, API);
    expect(checkRewrite(content, source, "", "p0:0", `${API} using GitHub Actions`)).toMatchObject({ ok: false, reason: expect.stringContaining("GitHub Actions") });
    expect(checkRewrite(content, source, "", "w0:0", `${SUPPORT} with Playwright`, "Playwright")).toMatchObject({ ok: false, reason: expect.stringContaining("Nothing about this bullet") });
    const panel = keywordPanel(content, source, { used: [], unused: ["Playwright", "Flask"], missing: [] });
    expect(panel.usable).toEqual([{ keyword: "Playwright", bullets: [] }, { keyword: "Flask", bullets: ["p0:0"] }]);
  });

  it("does not send a job's technology list to the model", () => {
    const sent = buildTailorPrompt(source, { company: "Acme", title: "Engineer", posting: "Playwright experience" }).messages[1]!.content;
    const candidate = JSON.parse(/<candidate>(.*)<\/candidate>/.exec(sent)![1]!) as { experience: Record<string, unknown>[] };
    expect(candidate.experience[0]).not.toHaveProperty("technologies");
    expect(JSON.stringify(candidate.experience[0])).not.toContain("keywords");
  });
});

describe("numbers survive", () => {
  it("keeps the source wording when any number is dropped, and says which", () => {
    const out = tailor("Built a support system that cut triage time 52% (39.8 → 19.0 min)", API);
    expect(out.experience[0]!.bullets[0]).toMatchObject({ text: SUPPORT, modelText: SUPPORT, dropped: ["2.1", "217"] });
    expect(errorsAt(out, "w0:0")).toEqual([]);
  });

  it("refuses a one-bullet rewrite that drops one", () => {
    const content = tailor(SUPPORT, API);
    expect(checkRewrite(content, source, "", "w0:0", "Reduced triage time 52% (39.8 → 19.0 min) with a 217-test suite")).toMatchObject({ ok: false, reason: expect.stringContaining("2.1") });
  });
});

describe("what counts as a job description", () => {
  const wall = "Salesforce Careers\nSign In\nSearch for Jobs\nSalesforce\nCreate Account\nPrivacy";
  it("is not a sign-in page or the company's own name", () => {
    expect(looksLikePosting(wall, "Salesforce")).toBe(false);
    expect(looksLikePosting("Requirements: Apex.", "Salesforce")).toBe(true);
    expect(looksLikePosting("Apex, Playwright", "Salesforce")).toBe(true);
  });
  it("never offers the company name as a keyword", () => {
    const report = lintTailoredResume(tailor(SUPPORT, API), source, "Salesforce requirements: Apex", "Salesforce, Inc.");
    expect([...report.keywords.used, ...report.keywords.unused, ...report.keywords.missing]).toEqual(["Apex"]);
  });
});
