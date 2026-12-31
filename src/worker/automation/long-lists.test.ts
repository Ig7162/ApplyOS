import { afterEach, describe, expect, it, vi } from "vitest";
import { readSelectOptions } from "./greenhouse/actions";

/** Lever, December 28: a university list of 2,966. Only the first 1,000 were read right before writing. */
afterEach(() => vi.unstubAllGlobals());

describe("a native list of thousands", () => {
  it("is read to its end", () => {
    const names = [...Array.from({ length: 2960 }, (_, i) => `School ${i}`), "University of North Carolina - Wilmington", "Other"];
    const select = { tagName: "SELECT", focus: () => undefined, options: [{ value: "", textContent: "Select...", disabled: false }, ...names.map((n) => ({ value: n, textContent: n, disabled: false }))] };
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", { activeElement: select, querySelector: () => select });
    expect(readSelectOptions({ selector: "select" })).toEqual(names);
  });
});
