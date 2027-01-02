import { describe, expect, it } from "vitest";
import { onVacation } from "./vacation";

describe("onVacation", () => {
  it("is on until the end of the last day, in the user's zone", () => {
    const at = new Date("2027-01-11T03:00:00Z");
    expect(onVacation(true, null, at, "UTC")).toBe(true);
    expect(onVacation(false, null, at, "UTC")).toBe(false);
    expect(onVacation(true, "2027-01-10", at, "America/New_York")).toBe(true);
    expect(onVacation(true, "2027-01-10", at, "UTC")).toBe(false);
  });
});
