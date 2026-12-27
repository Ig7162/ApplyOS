import { describe, expect, it } from "vitest";
import { leadAction } from "@/lib/live-controls";
import { reportEntry } from "./fill-report";
import { inlineFix } from "./inline-fix";
import { isLearnableQuestion } from "./learned-answers";
import { SECURITY_CODE_MESSAGE } from "./security-code";
import { stopReason } from "./stop-reason";

describe("Greenhouse's emailed security code", () => {
  it("is never answered here or remembered", () => {
    const entry = reportEntry({ label: "Security code", kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" });
    expect(inlineFix(entry)).toBeNull();
    expect(isLearnableQuestion({ label: entry.label, kind: entry.kind })).toBe(false);
  });

  it("leads to the page, never to a Submit of ours", () => {
    const at = { reason: "FINAL_REVIEW", requiredLeft: 0, inline: false, canSubmit: true, detail: SECURITY_CODE_MESSAGE };
    expect(leadAction({ ...at, controlling: false })).toEqual({ action: "control", primary: true });
    expect(leadAction({ ...at, controlling: true })).toEqual({ action: "press", primary: false });
    expect(stopReason({ reason: "FINAL_REVIEW", detail: SECURITY_CODE_MESSAGE })).toBe("Security code needed");
  });
});
