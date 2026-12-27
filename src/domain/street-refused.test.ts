import { describe, expect, it } from "vitest";
import { actionCause } from "./action-cause";
import { streetRefused } from "./home-address";

describe("streetRefused", () => {
  it("does not read what was there before typing as an objection", () => {
    expect(streetRefused({ invalid: true, error: "Address is required" }, { invalid: true, error: "Address is required" })).toBe(false);
    expect(streetRefused({ invalid: true }, { invalid: true })).toBe(false);
    expect(streetRefused({ invalid: true }, { invalid: true, error: "This field is required" })).toBe(false);
  });
  it("reads a new mark or message as one", () => {
    expect(streetRefused({}, { invalid: true })).toBe(true);
    expect(streetRefused({}, { error: "Please select an address from the list" })).toBe(true);
    expect(streetRefused({}, { error: "This field is required" })).toBe(true);
    expect(streetRefused({ invalid: true, error: "Required" }, { error: "Enter a valid address" })).toBe(true);
  });
});

describe("actionCause", () => {
  it("names the driver's refusals without keeping its words", () => {
    expect(actionCause("locator.fill: Error: Element is not an <input>, <textarea> or [contenteditable] element")).toBe("NOT_INPUT");
    expect(actionCause("page.evaluate: Execution context was destroyed, most likely because of a navigation")).toBe("NAVIGATED");
    expect(actionCause("page.evaluate: ReferenceError: __name is not defined")).toBe("PAGE_SCRIPT");
    expect(actionCause("locator.click: Target page, context or browser has been closed")).toBe("CLOSED");
    expect(actionCause("something else")).toBe("OTHER");
  });
});
