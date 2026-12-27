import { describe, expect, it } from "vitest";
import { pageReport, readPageAnswers } from "./page-value";
import type { PageLike } from "./types";

/** Answers the value reader with `values`; records which selectors were asked for. */
function page(values: string[][]) {
  const asked: string[] = [];
  const fake = {
    url: () => "https://x.test",
    evaluate: async (_fn: unknown, arg?: { selectors?: string[] }) => {
      if (!arg?.selectors) return undefined;
      asked.push(...arg.selectors);
      return values;
    },
  } as unknown as PageLike;
  return { fake, asked };
}
const field = (selector: string, label: string, over = {}) => ({ selector, label, kind: "text", required: true, filled: true, ...over });
const signal = new AbortController().signal;

describe("readPageAnswers", () => {
  it("shows what the page held and marks a difference from the saved answer", async () => {
    const p = page([["Raleigh"], ["Zelda"]]);
    const out = await readPageAnswers(p.fake, signal, [
      { field: field("#city", "City"), ruled: { kind: "VALUE", value: "Wilmington" } },
      { field: field("#first", "First name"), ruled: { kind: "VALUE", value: "Zelda" } },
    ]);
    expect(pageReport(out.get("#city"))).toEqual({ value: "Raleigh", flag: "check", from: { site: { had: "Raleigh", mine: "Wilmington" } } });
    expect(pageReport(out.get("#first"))).toEqual({ value: "Zelda" });
  });

  it("never reads a self-ID field", async () => {
    const p = page([[""]]);
    const out = await readPageAnswers(p.fake, signal, [{ field: field("#g", "Gender"), ruled: { kind: "SKIP" } }]);
    expect(p.asked).toEqual([""]);
    expect(out.size).toBe(0);
  });
});
