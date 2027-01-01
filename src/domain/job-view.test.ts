import { describe, expect, it } from "vitest";
import { jobView } from "./job-view";

describe("which Jobs tab opens", () => {
  it("opens All when no tab was chosen and nothing is fresh", () => {
    expect(jobView(undefined, 0)).toBe("all");
  });

  it("opens Fresh when no tab was chosen and something is fresh", () => {
    expect(jobView(undefined, 2)).toBe("fresh");
  });

  it("keeps an explicit choice, empty or not", () => {
    expect(jobView("fresh", 0)).toBe("fresh");
    expect(jobView("saved", 5)).toBe("saved");
    expect(jobView("startups", 0)).toBe("startups");
  });

  it("treats a tab that does not exist as no choice", () => {
    expect(jobView("nonsense", 0)).toBe("all");
    expect(jobView(["fresh", "all"], 3)).toBe("fresh");
  });
});
