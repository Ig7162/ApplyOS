import { describe, expect, it } from "vitest";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { createZip, crc32 } from "@/lib/zip";
import type { FitPosting, FitProfile } from "./job-match";
import { rankSkillGaps } from "./skill-gaps";
import { buildPlanMessages, cleanRepoUrl, copiesPlan, ideaProblem, ideaSchema, parseIdeaReply, userBulletsSchema, type ProjectIdea } from "./skill-plan";
import { starterFiles, templateIdea } from "./skill-templates";

const profile: FitProfile = { experienceMonths: 6, skills: ["React"], needsSponsorship: false, willingToRelocate: true };
const posting = (tech: string[], over: Partial<FitPosting> = {}): FitPosting => ({
  title: "Software Engineer, New Grad",
  location: "Austin, TX",
  country: "US",
  remote: false,
  minYears: null,
  signals: { noSponsorship: false, entryLevel: false, tech },
  ...over,
});
const criteria = { ...DEFAULT_JOB_CRITERIA, cities: [], states: [] };
const rank = (postings: FitPosting[], evidence = "React", threshold = 90) => rankSkillGaps(postings, { criteria, profile, evidence, threshold });

describe("skill gaps", () => {
  it("leaves out what the user's data shows, by the tailored resume's rules", () => {
    const report = rank([posting(["Azure", "CI/CD", "JavaScript", "Golang"])], "React, TypeScript, GitHub Actions, Go");
    expect(report.gaps.map((g) => g.skill)).toEqual(["Azure"]);
  });

  it("ranks by good matches and counts threshold crossings", () => {
    const many = [posting(["Azure", "React"]), posting(["Azure", "React"]), posting(["Docker", "React"])];
    const report = rank(many);
    expect(report.goodMatches).toBe(3);
    expect(report.gaps.map((g) => [g.skill, g.inGood, g.percent])).toEqual([["Azure", 2, 67], ["Docker", 1, 33]]);
    // Set the threshold just above the current score: the extra shared skill crosses it.
    const base = rank([posting(["Azure", "React"])], "React", 101);
    expect(base.gaps[0]!.becomeStrong).toBe(0);
    const scoreNow = 50 + 20 + 10 + 4;
    expect(rank(many, "React", scoreNow + 1).gaps[0]!.becomeStrong).toBe(2);
  });

  it("ignores skills only poor matches ask for, and returns at most three", () => {
    expect(rank([posting(["Rust"], { title: "Senior Staff Engineer" })]).gaps).toEqual([]);
    expect(rank([posting(["Azure", "AWS", "Docker", "Kafka"])]).gaps).toHaveLength(3);
  });
});

const idea: ProjectIdea = templateIdea("Azure");
const withText = (text: string): ProjectIdea => ({ ...idea, goal: `${idea.goal} ${text}` });

describe("plan checks", () => {
  it("accepts every template, including the generic one", () => {
    for (const skill of ["Azure", "AWS", "Docker", "Kubernetes", "React Native", "Angular", "GraphQL", "Golang", "Rust", "Kafka", "Terraform", "Redis", "Scala"]) {
      const t = templateIdea(skill, "ApplyOS");
      expect(ideaSchema.safeParse(t).success, skill).toBe(true);
      expect(ideaProblem(t, skill), skill).toBeNull();
    }
  });

  it("refuses claims about the user and invented results", () => {
    for (const bad of ["You have strong React experience.", "Use your background in testing.", "As a software engineer intern, extend it.", "I built a similar tool."]) {
      expect(ideaProblem(withText(bad), "Azure"), bad).toBe("USER_CLAIM");
    }
    expect(ideaProblem(withText("This cuts latency by 40%."), "Azure")).toBe("METRIC");
  });

  it("allows links only to that skill's official docs", () => {
    expect(ideaProblem(withText("Read https://learn.microsoft.com/azure/ first."), "Azure")).toBeNull();
    for (const bad of [
      "See https://evil.example.com/a",
      "See http://learn.microsoft.com/azure",
      "See https://learn.microsoft.com.evil.io/x",
      "See https://user@learn.microsoft.com/x",
      "See www.example.org today",
      "Deploy from example.com/setup",
      "Read [docs](javascript:alert(1))",
    ]) {
      expect(ideaProblem(withText(bad), "Azure"), bad).toBe("LINK");
    }
    expect(ideaProblem(withText("Read https://learn.microsoft.com/azure/"), "Docker")).toBe("LINK");
    expect(ideaProblem(withText("Use ASP.NET, Node.js and ci.yml."), "Azure")).toBeNull();
    expect(ideaProblem(withText("<img src=x>"), "Azure")).toBe("MARKUP");
  });

  it("parses a reply only when it passes", () => {
    expect(parseIdeaReply(`Sure:\n${JSON.stringify(idea)}`, "Azure")).toEqual(idea);
    expect(parseIdeaReply(JSON.stringify({ ...idea, steps: ["one step only"] }), "Azure")).toBeNull();
    expect(parseIdeaReply(JSON.stringify(withText("You already know Azure.")), "Azure")).toBeNull();
    expect(parseIdeaReply("no json", "Azure")).toBeNull();
  });

  it("sends only the stack, without contact details", () => {
    const sent = buildPlanMessages("Azure", { projects: [{ name: "Tool a@b.com", technologies: ["React"] }], skills: ["SQL"] })[1]!.content;
    expect(sent).toContain("SQL");
    expect(sent).not.toContain("a@b.com");
  });
});

describe("the user's own words", () => {
  it("needs one to three real bullets and notices copied plan text", () => {
    expect(userBulletsSchema.safeParse(["", ""]).success).toBe(false);
    expect(userBulletsSchema.safeParse(["a".repeat(20), "b".repeat(20), "c".repeat(20), "d".repeat(20)]).success).toBe(false);
    expect(copiesPlan(idea.steps[3]!, idea)).toBe(true);
    expect(copiesPlan("Deployed my notes API to Azure with a Bicep file", idea)).toBe(false);
  });

  it("takes only github repository links", () => {
    expect(cleanRepoUrl("https://github.com/me/tool.git")).toBe("https://github.com/me/tool");
    for (const bad of ["http://github.com/me/tool", "https://github.com.evil.io/me/tool", "https://github.com/me", "https://x@github.com/me/tool", "nope"]) {
      expect(cleanRepoUrl(bad), bad).toBeNull();
    }
  });
});

/** Reads a stored (uncompressed) zip back. */
function unzip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  for (let at = 0; buf.readUInt32LE(at) === 0x04034b50; ) {
    const size = buf.readUInt32LE(at + 18);
    const nameLength = buf.readUInt16LE(at + 26);
    const name = buf.subarray(at + 30, at + 30 + nameLength).toString("utf8");
    const data = buf.subarray(at + 30 + nameLength, at + 30 + nameLength + size);
    expect(crc32(data)).toBe(buf.readUInt32LE(at + 14));
    out[name] = data.toString("utf8");
    at += 30 + nameLength + size;
  }
  return out;
}

describe("starter download", () => {
  const input = { skill: "Azure", idea, fullName: "Ada Lovelace", year: 2026 };

  it("holds the readme, licence, ignore file and the skill's layout, deterministically", () => {
    const zip = createZip(starterFiles(input));
    expect(zip.equals(createZip(starterFiles(input)))).toBe(true);
    const files = unzip(zip);
    expect(Object.keys(files).sort()).toEqual([".github/workflows/ci.yml", ".gitignore", "LICENSE", "README.md", "infra/main.bicep", "src/.gitkeep"]);
    expect(files["README.md"]).toContain(`- [ ] ${idea.steps[0]}`);
    expect(files["README.md"]).toContain("## Demo");
    expect(files.LICENSE).toContain("Copyright (c) 2026 Ada Lovelace");
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });
});
