import { describe, expect, it } from "vitest";
import { handoffLabel } from "./handoff-labels";

describe("handoff codes in plain words", () => {
  it.each([
    ["LOGIN_REQUIRED", "Sign-in needed"],
    ["WORKDAY_ACCOUNT", "Workday account needed"],
    ["UNKNOWN_FIELD", "Questions need you"],
    ["FINAL_REVIEW", "Final review"],
    ["CAPTCHA", "CAPTCHA to solve"],
    ["NETWORK_ERROR", "Network error"],
  ])("%s", (code, words) => expect(handoffLabel(code)).toBe(words));
  it("leaves names alone", () => {
    for (const name of ["Resume", "GPA", "boards.greenhouse.io", "Application form"]) expect(handoffLabel(name)).toBe(name);
  });
});
