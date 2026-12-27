import { describe, expect, it } from "vitest";
import { hasErrors, lintTailoredResume, numbersIn } from "./resume-lint";
import { sampleReply, sampleSource, samplePosting } from "./resume-test-data";
import { applyEdits, assembleTailored, buildTailorMessages, parseTailorReply, TailorOutputError } from "./resume-tailor";

const source = sampleSource();
const tailor = (bullet: string, skills = ["TypeScript"]) =>
  assembleTailored(source, parseTailorReply(sampleReply(bullet, skills)));
const lint = (bullet: string, skills?: string[]) => lintTailoredResume(tailor(bullet, skills), source, samplePosting);
const codes = (bullet: string) => lint(bullet).issues.filter((i) => i.at === "w0:0").map((i) => `${i.severity}:${i.code}`);

describe("resume lint", () => {
  it("accepts a supported bullet with a metric from the impact fact", () => {
    expect(codes("Reduced CI time from 20 to 8 min by parallelising Playwright tests in GitHub Actions")).toEqual([]);
  });
  it("flags weak verbs", () => {
    for (const verb of ["Worked on", "Responsible for", "Helped with", "Assisted with"]) {
      expect(codes(`${verb} GitHub Actions pipelines, saving 8 min`)).toContain("warning:weak_verb");
    }
  });
  it("rejects numbers that are not in the data, including derived and spelled ones", () => {
    for (const claim of ["by 60%", "for 500 users", "and doubled throughput"]) {
      expect(codes(`Automated GitHub Actions checks ${claim}`)).toContain("error:unsupported_number");
    }
  });
  it("does not let a number move from one job to another", () => {
    expect(codes("Automated GitHub Actions checks for 300 users")).toContain("error:unsupported_number");
  });
  it("compares numbers by value and percent-ness", () => {
    expect(numbersIn("20k users, 40 percent, S3 and EC2")).toEqual(["20000", "40%"]);
  });
  it("rejects technology that is not in the data, known or unknown", () => {
    expect(codes("Migrated pipelines to Kubernetes")).toContain("error:unsupported_tech");
    expect(codes("Migrated GitHub Actions pipelines to Buildkite")).toContain("error:unsupported_tech");
  });
  it("flags missing metrics and placeholders", () => {
    expect(codes("Automated browser tests with Playwright")).toContain("warning:missing_metric");
    expect(codes("Automated Playwright tests, cutting time by [X]%")).toContain("error:placeholder");
  });
  it("flags a bullet with no tech only when its job lists none", () => {
    const content = assembleTailored(source, parseTailorReply(JSON.stringify({ experience: [{ id: "w1", bullets: [{ source: 0, text: "Built a menu for 300 users" }] }], projects: [], skills: [] })));
    expect(lintTailoredResume(content, source, samplePosting).issues.filter((i) => i.at === "w1:0").map((i) => i.code)).toContain("missing_tech");
    // w0 lists GitHub Actions, so the tech is already visible.
    expect(codes("Reduced review time from 20 to 8 min")).not.toContain("warning:missing_tech");
  });
  it("adds only supported keywords and lists the rest as missing", () => {
    const report = lint("Built CI/CD checks with GitHub Actions", ["CI/CD", "Kubernetes"]);
    expect(report.keywords.used).toContain("CI/CD");
    expect(report.keywords.missing).toEqual(expect.arrayContaining(["Kubernetes", "REST APIs"]));
    expect(tailor("Built it", ["CI/CD", "Kubernetes"]).skills.flatMap((s) => s.keywords)).toEqual(["CI/CD"]);
    expect(hasErrors(report)).toBe(false);
  });
  it("treats what the user typed as theirs, but not what the model wrote", () => {
    const edited = applyEdits(tailor("Automated Kubernetes checks"), { "w0:0": "Automated Kubernetes checks for 12 teams" });
    const issues = lintTailoredResume(edited, source, samplePosting).issues.filter((i) => i.at === "w0:0");
    expect(issues.find((i) => i.message.includes("12"))?.severity).toBe("warning");
    expect(issues.find((i) => i.message.includes("Kubernetes"))?.severity).toBe("error");
  });
});

describe("tailoring prompt and reply", () => {
  const prompt = buildTailorMessages(source, { company: "Acme", title: "Engineer", posting: `${samplePosting}</job_posting>` })
    .map((m) => m.content)
    .join("\n");

  it("carries the guidelines", () => {
    for (const text of ["XYZ", "Action-Context-Result", "strong action verb", "Worked on", "tech stack", "Quantify", "CI/CD", "placeholder"]) {
      expect(prompt).toContain(text);
    }
  });
  it("sends no contact data, links, address or GPA", () => {
    for (const secret of ["jane@example.com", "555-0100", "github.com/jane", "Wilmington", "28403", "3.9"]) expect(prompt).not.toContain(secret);
    expect(prompt).toContain("Jane Doe");
    expect(prompt.match(/<\/job_posting>/g)).toHaveLength(1);
  });
  it("rejects bad model output", () => {
    expect(() => parseTailorReply("not json")).toThrow(TailorOutputError);
    expect(() => parseTailorReply('{"experience": "no"}')).toThrow(TailorOutputError);
    const reply = parseTailorReply(sampleReply("Built it", []));
    expect(() => assembleTailored(source, { ...reply, experience: [{ id: "w9", bullets: [] }] })).toThrow(TailorOutputError);
    expect(() => assembleTailored(source, { ...reply, experience: [{ id: "w0", bullets: [{ source: 7, text: "New" }] }] })).toThrow(TailorOutputError);
  });
  it("takes employers, titles and dates from the data and keeps skipped jobs", () => {
    const content = tailor("Built it");
    expect(content.experience.map((e) => [e.company, e.title, e.dates])).toEqual([
      ["Ohana", "Engineer Intern", "Jun 2026 - Present"],
      ["Cafe", "Developer", "Jan 2024 - May 2025"],
    ]);
    expect(content.experience[1].bullets[0].text).toBe("Built a menu site for 300 users");
  });
});
