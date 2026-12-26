import { describe, expect, it } from "vitest";
import type { RecheckField } from "./fill-recheck";
import { reportEntry } from "./fill-report";
import { normalizeLabel } from "./form-field-mapping";
import { createPreparedCapture, findPrepared, relabelReplayed, replayMayAutoSubmit, type PreparedAnswer } from "./prepared";

const field = (label: string, kind: string, value: string | undefined, over: Partial<RecheckField> = {}): RecheckField => ({
  label, kind, required: true, filled: value !== undefined, eeo: false, ...(value !== undefined ? { value } : {}), ...over,
});

describe("what is kept", () => {
  it("keeps typed answers and never EEO, passwords, files, consents or signatures", () => {
    const capture = createPreparedCapture();
    capture.observe([
      field("GPA", "text", "3.7"),
      field("Why us?", "textarea", "Because."),
      field("Email", "email", "a@b.test"),
      field("Gender", "select", "Female"),
      field("Veteran status", "radio", "No", { eeo: true }),
      field("Password", "text", "hunter2"),
      field("Create a password", "password", "hunter2"),
      field("Resume", "file", "resume.pdf"),
      field("I agree to the terms", "checkbox", "yes"),
      field("Do you consent to a background check?", "radio", "Yes"),
      field("Electronic signature", "text", "Zelda"),
      field("Date of birth", "date", "2000-01-01"),
    ]);
    const report = [
      reportEntry({ label: "Race", kind: "select", required: false, outcome: "FILLED", source: "eeo", value: "x" }),
      reportEntry({ label: "Resume", kind: "file", required: true, outcome: "FILLED", source: "profile", value: "r.pdf" }),
    ];
    expect(capture.answers(report).map((a) => a.labelKey)).toEqual(["gpa", "why us", "email"]);
  });

  it("adds earlier pages from the report, but never a masked value", () => {
    const report = [
      reportEntry({ label: "City", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Raleigh" }),
      reportEntry({ label: "Phone", kind: "tel", required: true, outcome: "FILLED", source: "profile", value: "9105551234" }),
      reportEntry({ label: "Why us?", kind: "textarea", required: true, outcome: "AI_DRAFT", source: "ai", value: "A draft." }),
    ];
    expect(createPreparedCapture().answers(report)).toMatchObject([
      { labelKey: "city", values: ["Raleigh"], origin: "rules" },
      { labelKey: "why us", origin: "draft" },
    ]);
  });

  it("drops a field the user emptied, and one of two fields sharing a label", () => {
    const capture = createPreparedCapture([{ labelKey: "gpa", kind: "text", values: ["3.0"], origin: "you" }]);
    capture.observe([field("GPA", "text", undefined), field("School", "text", "A"), field("School", "text", "B")]);
    expect(capture.answers([])).toEqual([]);
  });
});

describe("replay", () => {
  const saved: PreparedAnswer[] = [
    { labelKey: "team", kind: "select", values: ["Growth"], origin: "you" },
    { labelKey: "why us", kind: "textarea", values: ["x".repeat(900)], origin: "draft" },
    { labelKey: "gender", kind: "select", values: ["Female"], origin: "you" },
  ];

  it("takes a choice only when the form still offers it", () => {
    expect(findPrepared({ label: "Team *", kind: "select", options: ["Platform", "Growth"] }, saved)).toMatchObject({ value: "Growth", origin: "you" });
    expect(findPrepared({ label: "Team", kind: "select", options: ["Platform"] }, saved)).toBeNull();
  });

  it("returns long essays unless the field is now shorter, and never EEO", () => {
    expect(findPrepared({ label: "Why us?", kind: "textarea" }, saved)?.value).toHaveLength(900);
    expect(findPrepared({ label: "Why us?", kind: "textarea", maxLength: 100 }, saved)).toBeNull();
    expect(findPrepared({ label: "Gender", kind: "select", options: ["Female"] }, saved)).toBeNull();
  });

  it("never puts a rules-made value back into a box about another person", () => {
    const label = "If you were referred by a current employee, please provide their first and last name.";
    const report = [reportEntry({ label, kind: "text", required: false, outcome: "FILLED", source: "profile", value: "Zelda Test" })];
    const capture = createPreparedCapture();
    capture.observe([field(label, "text", "Zelda Test"), field("First Name", "text", "Zelda")]);
    const kept = capture.answers(report);
    expect(kept.map((a) => a.labelKey)).toEqual(["first name"]);
    expect(findPrepared({ label: "First Name", kind: "text" }, kept)).toMatchObject({ value: "Zelda" });

    const old: PreparedAnswer = { labelKey: kept[0]!.labelKey, kind: "text", values: ["Zelda Test"], origin: "rules" };
    const stored = { ...old, labelKey: normalizeLabel(label) };
    expect(findPrepared({ label, kind: "text" }, [stored])).toBeNull();
    expect(createPreparedCapture([stored]).answers([])).toEqual([]);
    expect(findPrepared({ label: "First Name", kind: "text" }, [{ ...old, labelKey: "first name" }])).not.toBeNull();

    const typed: PreparedAnswer = { ...stored, values: ["Sam Referrer"], origin: "you" };
    expect(findPrepared({ label, kind: "text" }, [typed])).toMatchObject({ value: "Sam Referrer", origin: "you" });
    expect(createPreparedCapture([typed]).answers([])).toEqual([typed]);
  });

  it("is reported as whoever wrote it", () => {
    const entry = reportEntry({ label: "Why us?", kind: "textarea", required: true, outcome: "FILLED", source: "past_answer", value: "x" });
    expect(relabelReplayed(entry, "draft")).toMatchObject({ outcome: "AI_DRAFT", source: "ai" });
    expect(relabelReplayed(entry, "you")).toMatchObject({ outcome: "FILLED", source: "you" });
  });

  it("may auto-submit only a form nobody touched, with nothing AI-made or flagged", () => {
    const clean = { humanTouched: false, answers: [{ ...saved[0]!, origin: "rules" as const }], notes: ["Today's limit of 10 automatic submissions is reached"] };
    expect(replayMayAutoSubmit(clean)).toBe(true);
    expect(replayMayAutoSubmit({ ...clean, humanTouched: true })).toBe(false);
    expect(replayMayAutoSubmit({ ...clean, answers: saved })).toBe(false);
    expect(replayMayAutoSubmit({ ...clean, notes: ["The double-check flagged: City"] })).toBe(false);
  });
});
