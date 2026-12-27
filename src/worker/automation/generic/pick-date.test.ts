import { describe, expect, it } from "vitest";
import type { LocatorLike, PageLike } from "../types";
import { pickDate } from "./widgets";

const target = { found: true, tag: "input", type: "text", readonly: false, unsafe: false, placeholder: "MM/DD/YYYY", rating: false, selected: false, min: "1920-01-01", max: "", step: "" };

/** A date box whose first write the driver refuses; key by key it takes the text. */
function page(failures: { fill: number }): { page: PageLike; value: () => string } {
  let value = "";
  const input = {
    fill: async (v: string) => {
      if (v !== "" && failures.fill-- > 0) throw new Error("locator.fill: Error: Element is not an <input>");
      value = v;
    },
    pressSequentially: async (v: string) => void (value = v),
    inputValue: async () => value,
    click: async () => {},
  } as unknown as LocatorLike;
  const fake = {
    locator: () => input,
    evaluate: async (fn: { name: string }) => (fn.name === "inspectWidgetTarget" ? target : undefined),
  } as unknown as PageLike;
  return { page: fake, value: () => value };
}

describe("pickDate", () => {
  it("types the date when filling it throws", async () => {
    const box = page({ fill: 1 });
    await pickDate(box.page, "[data-applyos-aid=\"1\"]", "January 4, 2027", async () => {});
    expect(box.value()).toBe("01/04/2027");
  });
});
