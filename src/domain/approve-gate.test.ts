import { describe, expect, it } from "vitest";
import { approveBlockedReason } from "./approve-gate";

describe("approveBlockedReason", () => {
  it("needs a preview before a draft or rejected version is approved", () => {
    for (const status of ["DRAFT", "REJECTED"] as const) {
      expect(approveBlockedReason({ status, previewed: false, unsaved: false })).toBe("Open the preview first");
      expect(approveBlockedReason({ status, previewed: true, unsaved: false })).toBeNull();
    }
  });

  it("blocks unsaved edits, which the preview does not show", () => {
    expect(approveBlockedReason({ status: "DRAFT", previewed: true, unsaved: true })).toMatch(/edits to be saved/);
    expect(approveBlockedReason({ status: "APPROVED", previewed: false, unsaved: true })).toMatch(/edits to be saved/);
  });

  it("blocks while the checks report an error, even after a preview", () => {
    expect(approveBlockedReason({ status: "DRAFT", previewed: true, unsaved: false, errors: 1 })).toMatch(/Fix or confirm 1 error first/);
  });

  it("does not ask again for an already approved version", () => {
    expect(approveBlockedReason({ status: "APPROVED", previewed: false, unsaved: false })).toBeNull();
  });
});
