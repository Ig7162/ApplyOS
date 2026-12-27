import { describe, expect, it } from "vitest";
import { autoUseBlockers, autoUseCode, differsFromSource, draftMatchesSource, isMachineContent, needsReading, repairForAutoUse } from "./auto-use-gate";
import { headingClaims, lintTailoredResume, type LintIssue, type LintReport } from "./resume-lint";
import { assembleTailored, type TailoredResume } from "./resume-tailor";
import { sampleSource } from "./resume-test-data";

const source = sampleSource();
const plain = assembleTailored(source, { experience: [], projects: [], skills: [] });
const withBullet = (text: string): TailoredResume => ({
  ...plain,
  experience: plain.experience.map((e) => (e.id === "w0" ? { ...e, bullets: [{ ...e.bullets[0]!, text, modelText: text }] } : e)),
});
const report = (issues: LintIssue[], pages = 1): LintReport => ({ issues, pages, wordCount: 100, keywords: { used: [], unused: [], missing: [] } });
const issue = (code: LintIssue["code"], extra: Partial<LintIssue> = {}): LintIssue => ({ severity: "warning", code, at: "w0:0", message: "m", ...extra });
const kinds = (issues: LintIssue[], content = plain, pages = 1) => autoUseBlockers(report(issues, pages), content, source).map((b) => b.kind);
const original = source.experience[0]!.bullets[0]!.text;

describe("automatic use gate", () => {
  it.each<[string, LintIssue, string[]]>([
    ["error", issue("unsupported_number", { severity: "error" }), ["claim"]],
    ["typed number", issue("unsupported_number"), ["claim"]],
    ["typed tech", issue("unsupported_tech"), ["claim"]],
    ["confirmed", issue("unsupported_tech", { confirmed: true }), ["claim"]],
    ["dropped number", issue("dropped_number", { severity: "error" }), ["claim"]],
    ["placeholder", issue("placeholder", { severity: "error" }), ["claim"]],
    ["filler", issue("filler_wording"), ["style"]],
    ["missing metric", issue("missing_metric"), []],
    ["missing tech", issue("missing_tech"), []],
    ["weak verb the source has", issue("weak_verb"), []],
    ["word count", issue("too_long", { at: undefined }), []],
    ["as many bullets as the source", issue("too_many_bullets", { at: "w0:0" }), []],
  ])("%s", (_name, found, expected) => {
    expect(kinds([found])).toEqual(expected);
  });

  it("blocks a new weak opening, a lost technology and a second page", () => {
    expect(kinds([issue("weak_verb", { at: "w1:0" })])).toEqual(["style"]);
    expect(kinds([], withBullet("Improved CI with Playwright"))).toEqual(["style"]);
    expect(kinds([], plain, 2)).toEqual(["length"]);
    expect(autoUseCode([{ kind: "style" }, { kind: "claim" }])).toBe("LINT_FINDING");
    expect(autoUseCode([{ kind: "length" }])).toBe("TOO_LONG");
  });

  it("repairs blocked bullets and skills, and knows when nothing is left", () => {
    const content = { ...withBullet("Improved CI"), skills: [{ name: "Languages", keywords: ["TypeScript", "Rust"] }] };
    expect(differsFromSource(content, source)).toBe(true);
    const fixed = repairForAutoUse(content, [{ kind: "style", at: "w0:0" }, { kind: "claim", at: "skills" }], source);
    expect(fixed.experience[0]!.bullets[0]).toMatchObject({ text: original, modelText: original, restored: true });
    expect(fixed.skills).toEqual([{ name: "Languages", keywords: ["TypeScript"] }]);
    expect(differsFromSource(fixed, source)).toBe(false);
  });

  it("tells a machine draft from an edited or outdated one", () => {
    expect(isMachineContent(plain)).toBe(true);
    const edited = { ...plain, experience: plain.experience.map((e) => ({ ...e, bullets: e.bullets.map((b) => ({ ...b, text: `${b.text}!` })) })) };
    expect(isMachineContent(edited)).toBe(false);
    expect(draftMatchesSource(plain, source)).toBe(true);
    expect(draftMatchesSource(plain, { ...source, experience: source.experience.map((e) => ({ ...e, title: "Other" })) })).toBe(false);
  });

  it.each(["Languages", "Frameworks", "Tools", "Cloud & DevOps", "Developer Tools and Platforms", "TypeScript Libraries"])("allows the heading %s", (name) => {
    expect(headingClaims(name, source)).toEqual([]);
  });

  it.each(["Kubernetes", "Machine Learning", "Splunk Tooling", "Expert Languages"])("blocks and repairs the heading %s", (name) => {
    const content = { ...plain, skills: [{ name, keywords: ["TypeScript"] }] };
    const lint = lintTailoredResume(content, source, "");
    expect(lint.issues.some((i) => i.at === "skills" && i.severity === "error" && i.code === "unsupported_tech")).toBe(true);
    expect(repairForAutoUse(content, [{ kind: "claim", at: "skills" }], source).skills).toEqual([{ name: "Languages", keywords: ["TypeScript"] }]);
  });

  it("uses a neutral heading when the source has no group for the keywords", () => {
    const content = { ...plain, skills: [{ name: "Kubernetes", keywords: ["Playwright"] }] };
    expect(repairForAutoUse(content, [{ kind: "claim", at: "skills" }], source).skills).toEqual([{ name: "Skills", keywords: ["Playwright"] }]);
  });

  it("asks for a read of an unread resume with a note or a repair", () => {
    const row = { autoApproved: true, lint: report([]), content: plain };
    expect(needsReading(row)).toBe(false);
    expect(needsReading({ ...row, lint: report([issue("missing_metric")]) })).toBe(true);
    expect(needsReading({ ...row, content: { ...plain, readFirst: true } })).toBe(true);
    expect(needsReading({ ...row, autoApproved: false, lint: report([issue("missing_metric")]) })).toBe(false);
  });
});
