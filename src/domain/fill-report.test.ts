import { describe, expect, it } from "vitest";
import { buildReportView, fillReportEntrySchema, formatReportCounts, reportEntry, sanitizeReportValue, type ReportValueInput } from "./fill-report";

const base: ReportValueInput = { label: "Question", kind: "text", outcome: "FILLED", source: "profile" };
const clean = (over: Partial<ReportValueInput>) => sanitizeReportValue({ ...base, ...over });

describe("sanitizeReportValue", () => {
  it.each([
    [{ source: "eeo" as const, value: "Female" }],
    [{ label: "Gender", value: "Female" }],
    [{ label: "Race / Ethnicity", source: "ai" as const, value: "Asian" }],
    [{ label: "Veteran status", value: "No" }],
    [{ label: "Disability status", value: "No" }],
    [{ label: "What is your age?", value: "24" }],
    [{ label: "Password", value: "hunter2" }],
    [{ kind: "password", value: "hunter2" }],
  ])("gives no value for %o", (over) => expect(clean(over)).toBeUndefined());

  it("masks email and phone", () => {
    expect(clean({ kind: "email", value: "zelda.q@example.test" })).toBe("z***@example.test");
    expect(clean({ value: "reach me: zelda.q@example.test" })).toBe("reach me: z***@example.test");
    expect(clean({ kind: "tel", value: "(910) 555-0188" })).toBe("***0188");
    expect(clean({ label: "Phone", value: "910-555-0188" })).toBe("***0188");
    expect(clean({ value: "+1 910 555 0188" })).toBe("***0188");
    expect(clean({ value: "call 910-555-0188 anytime" })).not.toContain("555");
  });

  it("is safe to apply twice", () => {
    for (const over of [{ kind: "email", value: "a@b.co" }, { kind: "tel", value: "910-555-0188" }]) {
      const once = clean(over);
      expect(clean({ ...over, value: once })).toBe(once);
    }
  });

  it("keeps only a file's name, joins lists, truncates the rest and keeps AI drafts whole", () => {
    expect(clean({ kind: "file", value: "/srv/uploads/u1/resume.pdf" })).toBe("resume.pdf");
    expect(clean({ value: ["English", "Spanish"] })).toBe("English; Spanish");
    expect(clean({ value: "x".repeat(5000) })).toHaveLength(1000);
    const draft = "word ".repeat(260).trim();
    expect(clean({ outcome: "AI_DRAFT", source: "ai", value: draft })).toBe(draft);
  });

  it("builds schema-valid entries with a capped label", () => {
    const entry = reportEntry({ ...base, label: `  Long\n${"l".repeat(500)}`, required: true, value: "v" });
    expect(fillReportEntrySchema.parse(entry)).toEqual(entry);
    expect(entry.label).toHaveLength(200);
  });
});

describe("buildReportView", () => {
  it("groups, puts required first and counts", () => {
    const entry = (outcome: ReportValueInput["outcome"], required: boolean, label: string) => reportEntry({ ...base, outcome, required, label });
    const view = buildReportView([
      entry("FAILED", false, "optional failed"),
      entry("NEEDS_YOU", true, "required"),
      entry("FILLED", true, "name"),
      entry("AI_DRAFT", true, "why"),
      entry("AI_FILLED", true, "pick"),
      entry("SKIPPED", false, "extra"),
    ]);
    expect(view.needsYou.map((e) => e.label)).toEqual(["required", "optional failed"]);
    expect(view.ai.map((e) => e.label)).toEqual(["why", "pick"]);
    expect(view.counts).toEqual({ filled: 1, ai: 2, needsYou: 2, skipped: 1 });
    expect(formatReportCounts({ filled: 28, ai: 2, needsYou: 1, skipped: 0 })).toBe("28 filled · 2 AI · 1 needs you");
  });
});
