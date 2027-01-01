import { describe, expect, it } from "vitest";
import { ARCHIVE_AFTER_DAYS, isArchived } from "./archive";

const now = new Date("2026-12-31T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

describe("isArchived", () => {
  it("archives after 14 days with no activity", () => {
    expect(ARCHIVE_AFTER_DAYS).toBe(14);
    expect(isArchived({ preparedAt: daysAgo(15), activeAt: null, sent: false }, now)).toBe(true);
    expect(isArchived({ preparedAt: daysAgo(13), activeAt: null, sent: false }, now)).toBe(false);
  });

  it("counts from the latest activity", () => {
    expect(isArchived({ preparedAt: daysAgo(40), activeAt: daysAgo(1), sent: false }, now)).toBe(false);
    expect(isArchived({ preparedAt: daysAgo(40), activeAt: daysAgo(20), sent: false }, now)).toBe(true);
    expect(isArchived({ preparedAt: daysAgo(2), activeAt: daysAgo(20), sent: false }, now)).toBe(false);
  });

  it("never archives one that may have been sent", () => {
    expect(isArchived({ preparedAt: daysAgo(99), activeAt: null, sent: true }, now)).toBe(false);
  });
});
