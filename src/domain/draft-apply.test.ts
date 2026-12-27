import { describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { verifyClaims } from "./claim-verification";
import { applyChange, bulletAt, fitApply, refusal, undoApply, type Apply } from "./draft-apply";
import { buildSourceResume, resumeFactsSchema } from "./resume-facts";
import { lintTailoredResume } from "./resume-lint";
import { assembleTailored, parseTailorReply } from "./resume-tailor";

const A = "Built a support system for the sales team";
const B = "Automated weekly reports with Apex, saving 3 hours";
const source = buildSourceResume(
  resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Jane Doe", email: "jane@example.com", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
    work: [{ company: "Ohanafy", title: "Intern", startDate: "2026-06", endDate: null, highlights: [A, B] }],
    education: [],
    skills: [{ name: "Tools", keywords: ["Apex", "Docker"] }],
  }),
  resumeFactsSchema.parse({ work: [], projects: [] }),
);
const content = assembleTailored(
  source,
  parseTailorReply(JSON.stringify({ experience: [{ id: "w0", bullets: [{ source: 0, text: A }, { source: 1, text: B }] }], projects: [], skills: [{ name: "Tools", keywords: ["Apex"] }] })),
);
const lint = (c: typeof content) => lintTailoredResume(c, source, "");
const make = (apply: Apply) => {
  const next = applyChange(content, apply)!;
  return { next, refused: refusal(lint(content), lint(next)), undone: undoApply(next) };
};

describe("apply it", () => {
  it.each<[string, Apply]>([
    ["a rewrite", { kind: "rewrite", at: "w0:0", text: "Engineered a support system for the sales team" }],
    ["a supported skill", { kind: "skill", keyword: "Docker" }],
    ["a bullet move", { kind: "top", at: "w0:1" }],
    ["the user's own number", { kind: "append", at: "w0:0", text: "used by 40 reps" }],
    ["their own wording", { kind: "original", at: "w0:0" }],
  ])("applies %s and can take it back", (_name, apply) => {
    const { next, refused, undone } = make(apply);
    expect(refused).toBeNull();
    expect(next.undo).toBeDefined();
    expect(undone).toEqual(content);
  });

  it("moves, adds and appends what it says", () => {
    expect(make({ kind: "top", at: "w0:1" }).next.experience[0]!.bullets.map((b) => b.text)).toEqual([B, A]);
    expect(make({ kind: "skill", keyword: "Docker" }).next.skills[0]!.keywords).toContain("Docker");
    expect(bulletAt(make({ kind: "append", at: "w0:0", text: "used by 40 reps" }).next, "w0:0")!.text).toBe(`${A}, used by 40 reps`);
  });

  it("keeps the user's own number as their claim, never verified", () => {
    const { next } = make({ kind: "append", at: "w0:0", text: "used by 40 reps" });
    const report = lint(next);
    expect(report.issues.find((i) => i.code === "unsupported_number")?.severity).toBe("warning");
    expect(verifyClaims(next, source, report.issues).bullets["w0:0"]!.status).toBe("yours");
  });

  it("refuses an unsupported number or technology, with the reason", () => {
    expect(make({ kind: "rewrite", at: "w0:0", text: `${A}, used by 900 reps` }).refused).toContain("900");
    expect(make({ kind: "rewrite", at: "w0:0", text: `${A} with Kubernetes` }).refused).toContain("Kubernetes");
    expect(make({ kind: "skill", keyword: "Kubernetes" }).refused).toContain("Kubernetes");
    expect(make({ kind: "append", at: "w0:0", text: "for [X] users" }).refused).toContain("placeholder");
  });

  it("turns job-fit fixes into changes", () => {
    expect(fitApply({ kind: "move_bullet", text: "", bullet: B }, content)).toEqual({ kind: "top", at: "w0:1" });
    expect(fitApply({ kind: "lead_with_number", text: "", bullet: B }, content)).toEqual({ kind: "top", at: "w0:1" });
    expect(fitApply({ kind: "add_skill", text: "", term: "Docker" }, content)).toEqual({ kind: "skill", keyword: "Docker" });
    expect(fitApply({ kind: "ask_number", text: "", bullet: A }, content)).toBeNull();
    expect(fitApply({ kind: "ask_number", text: "", bullet: A }, content, "for 40 reps")).toEqual({ kind: "append", at: "w0:0", text: "for 40 reps" });
    expect(fitApply({ kind: "gap", text: "" }, content)).toBeNull();
  });
});
