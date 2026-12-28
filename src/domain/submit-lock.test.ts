import { describe, expect, it } from "vitest";
import { confirmSubmit, controlNeedsConfirm } from "./submit-lock";

describe("asking first", () => {
  it("names the company when it is known", () => {
    expect(confirmSubmit("Acme")).toBe("Send this application to Acme? This can't be undone.");
    expect(confirmSubmit()).toBe("Send this application? This can't be undone.");
  });
  it("asks before control wherever there may be a form to send, unknown waits included", () => {
    for (const reason of ["FINAL_REVIEW", "UNKNOWN_FIELD", null, "SOMETHING_NEW"]) expect(controlNeedsConfirm(reason)).toBe(true);
    for (const reason of ["LOGIN_REQUIRED", "CAPTCHA", "WORKDAY_ACCOUNT"]) expect(controlNeedsConfirm(reason)).toBe(false);
  });
});
