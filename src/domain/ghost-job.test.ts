import { describe, expect, it } from "vitest";
import { ghostReason, type RoleCopy } from "./ghost-job";

const now = new Date("2027-01-01T00:00:00Z");
const day = (n: number) => new Date(now.getTime() - n * 86_400_000);
const copy = (from: number, to: number | null = null): RoleCopy => ({ listedAt: day(from), closedAt: to === null ? null : day(to) });

describe("ghostReason", () => {
  it("says nothing about an ordinary posting", () => {
    expect(ghostReason([copy(20)], now)).toBeNull();
    expect(ghostReason([copy(200, 100)], now)).toBeNull();
    expect(ghostReason([], now)).toBeNull();
  });
  it("names one that has been open a long time", () => {
    expect(ghostReason([copy(75)], now)).toBe("Open for 75 days.");
  });
  it("names one taken down and put up again twice", () => {
    expect(ghostReason([copy(100, 80), copy(60, 40), copy(10)], now)).toBe("Taken down and reposted 2 times.");
    expect(ghostReason([copy(60, 40), copy(10)], now)).toBeNull();
  });
  it("does not count openings listed side by side, or an id swapped on the spot", () => {
    expect(ghostReason([copy(30), copy(29), copy(28)], now)).toBeNull();
    expect(ghostReason([copy(40, 30), copy(30, 20), copy(20)], now)).toBeNull();
  });
  it("forgets reposts from more than a year ago", () => {
    expect(ghostReason([copy(900, 880), copy(700, 600), copy(10)], now)).toBeNull();
  });
});
