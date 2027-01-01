import { describe, expect, it } from "vitest";
import { notesInput, parseTags, NOTE_MAX, TAGS_MAX } from "./notes";

describe("parseTags", () => {
  it("splits on commas, trims and drops repeats whatever their case", () => {
    expect(parseTags(" Dream job,  referral , dream JOB,, ")).toEqual(["Dream job", "referral"]);
    expect(parseTags("")).toEqual([]);
  });
});

describe("notesInput", () => {
  it("keeps line breaks in the note and turns an empty one into null", () => {
    expect(notesInput.parse({ note: "Call Sam\r\non Friday ", tags: "a" })).toEqual({ note: "Call Sam\non Friday", tags: ["a"] });
    expect(notesInput.parse({ note: "  ", tags: "" })).toEqual({ note: null, tags: [] });
  });

  it("refuses what is too long or too much", () => {
    expect(notesInput.safeParse({ note: "x".repeat(NOTE_MAX + 1), tags: "" }).success).toBe(false);
    expect(notesInput.safeParse({ note: "", tags: "x".repeat(25) }).success).toBe(false);
    expect(notesInput.safeParse({ note: "", tags: Array.from({ length: TAGS_MAX + 1 }, (_, i) => `t${i}`).join(",") }).success).toBe(false);
    expect(notesInput.safeParse({ note: "bad\u0000", tags: "" }).success).toBe(false);
  });
});
