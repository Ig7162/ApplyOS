import { describe, expect, it } from "vitest";
import { applyRecheck, type RecheckField } from "./fill-recheck";
import { buildReportView, reportEntry, requiredLeft, reviewSections } from "./fill-report";

const needs = (label: string, required = true, source: "none" | "eeo" = "none") =>
  reportEntry({ label, kind: "text", required, outcome: "NEEDS_YOU", source });
const field = (label: string, over: Partial<RecheckField> = {}): RecheckField =>
  ({ label, kind: "text", required: true, filled: true, eeo: false, value: "Blue", ...over });

describe("applyRecheck", () => {
  it("flips a filled field to FILLED by you, with a sanitized value", () => {
    const r = applyRecheck([needs("Color"), needs("Backup email")], [field("Color"), field("Backup email", { value: "ann@example.com" })]);
    expect(r.entries).toMatchObject([
      { outcome: "FILLED", source: "you", value: "Blue" },
      { outcome: "FILLED", source: "you", value: "a***@example.com" },
    ]);
    expect(applyRecheck(r.entries, [field("Color"), field("Backup email", { value: "ann@example.com" })]).changed).toBe(false);
  });

  it("never values EEO answers", () => {
    const r = applyRecheck(
      [needs("Gender"), needs("Status", true, "eeo"), needs("Question 9")],
      [field("Gender"), field("Status"), field("Question 9", { eeo: true })],
    );
    expect(r.entries.map((e) => [e.outcome, e.value])).toEqual([["FILLED", undefined], ["FILLED", undefined], ["FILLED", undefined]]);
  });

  it("goes back to NEEDS_YOU when the user clears it, and leaves fields from other pages alone", () => {
    const once = applyRecheck([needs("Color"), needs("Elsewhere")], [field("Color")]).entries;
    expect(once[1]).toMatchObject({ outcome: "NEEDS_YOU" });
    const cleared = applyRecheck(once, [field("Color", { filled: false, value: undefined })]).entries;
    expect(cleared[0]).toMatchObject({ outcome: "NEEDS_YOU", source: "none" });
  });

  it("adds a required question that appeared, but not for an unrelated page", () => {
    const r = applyRecheck([needs("Color")], [field("Color"), field("Why blue?", { filled: false })]);
    expect(r.entries[1]).toMatchObject({ label: "Why blue?", outcome: "NEEDS_YOU" });
    expect(applyRecheck([needs("Color")], [field("Search", { filled: false })]).entries).toHaveLength(1);
  });

  it("hides Needs you once nothing required is left", () => {
    const view = buildReportView([needs("Color"), needs("Nickname", false)]);
    expect(requiredLeft(view)).toBe(1);
    expect(reviewSections(view).needsYou).toHaveLength(2);
    const after = buildReportView(applyRecheck([needs("Color"), needs("Nickname", false)], [field("Color")]).entries);
    expect(reviewSections(after).needsYou).toEqual([]);
    expect(reviewSections(after).skipped.map((e) => e.label)).toEqual(["Nickname"]);
  });
});
