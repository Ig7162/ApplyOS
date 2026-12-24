import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildSourceResume, EMPTY_RESUME_FACTS } from "./resume-facts";
import { hasErrors, lintTailoredResume, numbersIn } from "./resume-lint";
import { assembleTailored, parseTailorReply } from "./resume-tailor";
import { sampleReply } from "./resume-test-data";
import { containsWord } from "./resume-terms";

const GO_LIVE = "Supported TypeScript fixes through a customer's go-live";

function lint(sourceBullet: string, bullet: string, posting = "We need Go and TypeScript.", skills = ["TypeScript"]) {
  const resume = resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Jane Doe", email: "jane@example.com", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
    work: [{ company: "Acme", title: "Intern", startDate: "2026-06", endDate: null, highlights: [sourceBullet] }],
    education: [],
    skills: [{ name: "Languages", keywords: skills }],
  });
  const source = buildSourceResume(resume, EMPTY_RESUME_FACTS);
  return lintTailoredResume(assembleTailored(source, parseTailorReply(sampleReply(bullet, []))), source, posting);
}
const errors = (from: string, to: string) => lint(from, to).issues.filter((i) => i.severity === "error").map((i) => i.message);

describe("number words and typography", () => {
  it.each([
    ["Built 3 workers in TypeScript", "Built three workers in TypeScript"],
    ["Built 4 Salesforce packages", "Built four Salesforce packages"],
    ["Compared 3 TSP-solving strategies", "Compared three TSP\u2011solving strategies"],
    ["Built three workers", "Built 3 workers"],
    ["Built an AI-powered tool with AI-driven search", "Built an AI\u2011powered tool with AI\u2010driven search"],
    ["Made builds 2.1x faster", "Made builds 2.1\u00d7 faster"],
    ["Raised coverage to 40%", "Raised coverage to forty percent"],
    ["Served 200 users", "Served two hundred users"],
    ["Ran 25 checks", "Ran twenty\u2011five checks"],
    ["Raised coverage by 15\u00a0percent", "Raised coverage by 15%"],
    ["Built one service", "Built 1 service"],
  ])("accepts %s -> %s", (from, to) => {
    expect(errors(from, to)).toEqual([]);
  });

  it("still rejects invented numbers, spelled or not", () => {
    for (const claim of ["5 workers", "five workers", "thirteen workers", "three hundred workers", "dozens of workers"]) {
      expect(hasErrors(lint("Built 3 workers", `Built 3 workers, then ${claim}`))).toBe(true);
    }
    expect(hasErrors(lint("Built one of the workers", "Built 1 worker"))).toBe(true);
  });
  it("converts only whole number words", () => {
    expect(numbersIn("someone, often, Three.js, one of them")).toEqual([]);
  });
});

describe("ambiguous technology names", () => {
  it("does not read go-live as Go", () => {
    const report = lint(GO_LIVE, GO_LIVE);
    expect(report.keywords.used).not.toContain("Go");
    expect(report.keywords.missing).toContain("Go");
    expect(hasErrors(report)).toBe(false);
  });
  it("still rejects an invented Go, even with go-live in the data", () => {
    for (const claim of ["Built services in Go", "Built Go-based services", "Built services in Golang", "Built services in Go\u2014fast", "Built Python/Go services"]) {
      expect(hasErrors(lint(GO_LIVE, claim))).toBe(true);
    }
  });
  it("still rejects other invented technology", () => {
    for (const claim of ["Built tools in R", "Built drivers in C", "Built services in Rust", "Ran Kubernetes"]) {
      expect(hasErrors(lint("Briefed the C-suite on R&D before go-live", claim))).toBe(true);
    }
  });
  it("accepts them when the candidate lists them", () => {
    const report = lint("Built services (Go)", "Built services in Go", "Go required", ["go"]);
    expect(hasErrors(report)).toBe(false);
    expect(report.keywords.used).toContain("Go");
  });
  it("needs a standalone capitalised token", () => {
    for (const text of ["go-live", "Go-live", "we go fast", "C-suite", "R&D", "Objective-C", "Series C"]) {
      for (const name of ["Go", "C", "R"]) expect(containsWord(text, name)).toBe(false);
    }
    expect(containsWord("Wrote it in Go.", "Go")).toBe(true);
    expect(containsWord("C/C++ and R, daily", "C")).toBe(true);
  });
});
