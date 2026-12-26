import { describe, expect, it } from "vitest";
import { diffWords } from "./word-diff";

describe("diffWords", () => {
  it("marks only the words that changed, on both sides", () => {
    const d = diffWords("Worked on CI with Playwright", "Automated CI with Playwright tests");
    expect(d.before).toEqual([{ text: "Worked on", changed: true }, { text: "CI with Playwright", changed: false }]);
    expect(d.after).toEqual([{ text: "Automated", changed: true }, { text: "CI with Playwright", changed: false }, { text: "tests", changed: true }]);
  });
  it("ignores case and surrounding punctuation, but not numbers or percent signs", () => {
    expect(diffWords("Built a site.", "built a site").after).toEqual([{ text: "built a site", changed: false }]);
    expect(diffWords("Cut time 40", "Cut time 40%").after.at(-1)).toEqual({ text: "40%", changed: true });
  });
  it("rebuilds each sentence and handles empty text", () => {
    const d = diffWords("a b c", "c b a");
    expect(d.before.map((p) => p.text).join(" ")).toBe("a b c");
    expect(d.after.map((p) => p.text).join(" ")).toBe("c b a");
    expect(diffWords("", "new")).toEqual({ before: [], after: [{ text: "new", changed: true }] });
  });
});
