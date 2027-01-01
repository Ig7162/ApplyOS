import { describe, expect, it } from "vitest";
import { likePattern, moveActive, searchTerm, wordsMatch } from "./search";

describe("searchTerm", () => {
  it("trims, caps and needs two characters before anything is looked up", () => {
    expect(searchTerm("  ac  ")).toBe("ac");
    expect(searchTerm("a")).toBeNull();
    expect(searchTerm(null)).toBeNull();
    expect(searchTerm("x".repeat(500))).toHaveLength(100);
  });
});

describe("likePattern", () => {
  it("takes the user's wildcards as text", () => {
    expect(likePattern("50%_a\\b")).toBe("%50\\%\\_a\\\\b%");
  });
});

describe("wordsMatch", () => {
  it("needs every word, in any order", () => {
    expect(wordsMatch("Job fit", "fit job")).toBe(true);
    expect(wordsMatch("Job fit", "fit x")).toBe(false);
    expect(wordsMatch("Job fit", "")).toBe(true);
  });
});

describe("moveActive", () => {
  it("wraps round both ends", () => {
    expect(moveActive(0, -1, 3)).toBe(2);
    expect(moveActive(2, 1, 3)).toBe(0);
    expect(moveActive(0, 1, 0)).toBe(0);
  });
});
