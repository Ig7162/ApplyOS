import { describe, expect, it } from "vitest";
import { reportEntry, type FillReportEntry } from "./fill-report";
import { answerFix } from "./inline-fix";
import { isLearnableQuestion } from "./learned-answers";
import { createPreparedCapture } from "./prepared";
import { screeningAnswers } from "./screening-panel";

const TEXTS = "May we use this number to send you text messages from TETRAMEM INC that pertain to your job application";
const FUTURE = "Would you like to be considered for other positions now or in the future?";
const entry = (label: string, value: string, kind = "select") =>
  reportEntry({ label, kind, required: true, outcome: "FILLED", source: "saved_answer", value, options: ["Yes", "No"] });

describe("a saved yes / no is reported as the answer, not as an agreement", () => {
  it("shows what was answered", () => {
    for (const [label, value] of [[TEXTS, "Yes"], [TEXTS, "No"], [FUTURE, "Yes"], [FUTURE, "No"]] as const) {
      expect(entry(label, value)).toMatchObject({ outcome: "FILLED", source: "saved_answer", value });
    }
    expect(reportEntry({ label: "Subscribe to our newsletter?", kind: "radio", required: false, outcome: "FILLED", source: "profile", value: "No" })).toMatchObject({ outcome: "FILLED", source: "saved_answer", value: "No" });
  });

  it("keeps real agreements as they were", () => {
    for (const label of ["I acknowledge that I have read the privacy notice", "I agree to the arbitration agreement", "I certify that the information is true and complete"]) {
      expect(entry(label, "Yes", "checkbox")).toMatchObject({ outcome: "AUTO_ACK", source: "saved_answer" });
      expect(entry(label, "Yes", "checkbox").value).toMatch(/^Acknowledged automatically/);
    }
  });

  it("makes nothing changeable, learnable, replayable or visible to the screening panel", () => {
    for (const label of [TEXTS, FUTURE]) {
      for (const kind of ["select", "radio", "combobox", "checkboxes", "text"]) {
        const e: FillReportEntry = entry(label, "Yes", kind);
        expect(answerFix(e, [e], false), `${label} ${kind}`).toBeNull();
        expect(answerFix(e, [e], true), `${label} ${kind}`).toBeNull();
        expect(createPreparedCapture().answers([e])).toEqual([]);
        expect(screeningAnswers([e])).toEqual([]);
      }
      expect(isLearnableQuestion({ label, kind: "select", options: ["Yes", "No"] })).toBe(false);
    }
  });
});

describe("saving an entry again", () => {
  it("keeps the whole question of a cut label", () => {
    const long = `${"Please read this first. ".repeat(12)}Will you require sponsorship?`;
    const first = reportEntry({ label: long, kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" });
    expect(reportEntry(first).wording).toBe(long);
  });
});
