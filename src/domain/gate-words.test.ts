import { describe, expect, it } from "vitest";
import { handoffLine, leadAction } from "@/lib/live-controls";
import { greyedButtonMessage, isPrivacyGateNotes, noticeGateMessage } from "./block-page";
import { preparedEnding } from "./ending";
import { coversTheForm } from "./ready-check";
import { emptyParkReason, stopReason } from "./stop-reason";

const dialog = { heading: "Privacy Notice and Security Agreement", text: "monitored", buttons: ["X", "Cancel", "I Agree"], filled: false, boxes: 0, covers: 35 };

describe("what stands in the way", () => {
  it("knows a dialog over the form from the form's own", () => {
    expect(coversTheForm(dialog)).toBe(true);
    expect(coversTheForm({ ...dialog, covers: 0 })).toBe(false);
    expect(coversTheForm({ ...dialog, buttons: ["Submit application"] })).toBe(false);
    expect(coversTheForm({ ...dialog, buttons: ["Next"], boxes: 4 })).toBe(false);
  });

  it("says why it stopped", () => {
    const note = noticeGateMessage(dialog.heading);
    expect(isPrivacyGateNotes([note])).toBe(true);
    expect(stopReason({ reason: "UNKNOWN_FIELD", detail: note })).toBe("Agree to the site's notice");
    expect(emptyParkReason({ reason: "UNKNOWN_FIELD", needs: 0, notes: [note] })).toBe("Agree to the site's notice first");
    expect(preparedEnding({ reason: "UNKNOWN_FIELD", needs: [], notes: [note] }).sentence).toBe("The site asks you to agree to its notice first.");
    expect(leadAction({ reason: "UNKNOWN_FIELD", controlling: false, requiredLeft: 0, inline: true, detail: note })).toEqual({ action: "control", primary: true });
  });

  it("says press Submit yourself only at the final review", () => {
    for (const detail of [greyedButtonMessage("Continue"), "Something on the page needs you."]) {
      expect(handoffLine({ reason: "UNKNOWN_FIELD", detail, fallback: "f", requiredLeft: 0 })).toBe(detail);
    }
    expect(handoffLine({ reason: "FINAL_REVIEW", detail: "d", fallback: "f", requiredLeft: 0 })).toContain("press Submit yourself");
  });
});
