import { describe, expect, it } from "vitest";
import { estimateClosing, failsAsClosed, typicalLifetime, urgencyPriority, type LifetimeHistory, type UrgencyPosting } from "./closing-soon";
import { runPriority } from "./fast-lane";

const DAY = 24 * 60 * 60_000;
const NOW = new Date("2026-12-23T12:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const posting = (openDays: number, over: Partial<UrgencyPosting> = {}): UrgencyPosting => ({
  sourceId: "s", postedAt: ago(openDays), atsUpdatedAt: null, firstSeenAt: ago(openDays), simplifyListedAt: null, closedAt: null, ...over,
});
const history = (own?: [number, number], global?: [number, number]): LifetimeHistory => ({
  bySource: new Map(own ? [["s", { samples: own[0], medianDays: own[1] }]] : []),
  global: global ? { samples: global[0], medianDays: global[1] } : null,
});

describe("typicalLifetime", () => {
  it("needs five samples, then falls back to all sources, then 30 days", () => {
    expect(typicalLifetime(["s"], history([5, 12], [50, 20]))).toEqual({ days: 12, basis: "source" });
    expect(typicalLifetime(["s"], history([4, 12], [50, 20]))).toEqual({ days: 20, basis: "global" });
    expect(typicalLifetime(["s"], history([4, 12], [4, 20]))).toEqual({ days: 30, basis: "default" });
  });
});

describe("estimateClosing", () => {
  const h = history([8, 12]);
  it("rises with days open and says closing soon within three days", () => {
    expect(estimateClosing([posting(2)], h, NOW)).toMatchObject({ urgency: 17, label: "Open ~2 days" });
    expect(estimateClosing([posting(10)], h, NOW)).toMatchObject({ urgency: 83, label: "Closing soon", reason: "This company usually closes roles in ~12 days; open 10 days" });
    expect(estimateClosing([posting(14)], h, NOW)).toMatchObject({ urgency: 100, label: "Closing soon" });
  });
  it("stops calling a long-running listing closing soon", () => {
    expect(estimateClosing([posting(90)], h, NOW)).toMatchObject({ urgency: 50, label: "Open ~90 days" });
  });
  it("counts the SimplifyJobs listing age", () => {
    expect(estimateClosing([posting(1, { simplifyListedAt: ago(10) })], h, NOW)?.label).toBe("Closing soon");
  });
  it("is closed only when no copy is open", () => {
    const closed = posting(10, { closedAt: ago(2) });
    expect(estimateClosing([closed], h, NOW)).toMatchObject({ urgency: 0, label: "Posting closed", closedAt: ago(2) });
    expect(estimateClosing([closed, posting(10)], h, NOW)?.closedAt).toBeNull();
  });
  it("is neutral with no posting", () => {
    expect(estimateClosing([], h, NOW)).toBeNull();
  });
});

describe("priority", () => {
  it("maps urgency onto 10..2, unknown in the middle, fast lane first", () => {
    expect([0, 50, 100].map((u) => urgencyPriority(u))).toEqual([10, 6, 2]);
    expect(urgencyPriority(null)).toBe(6);
    expect(runPriority(true, 0)).toBe(1);
    expect(runPriority(false, 100)).toBeGreaterThan(runPriority(true, 0));
  });
});

describe("failsAsClosed", () => {
  const run = { startedAt: null, attemptCount: 0, fastLane: false };
  const closed = (days: number) => estimateClosing([posting(10, { closedAt: ago(days) })], history(), NOW);
  it("needs 24 hours and a run that never started", () => {
    expect(failsAsClosed(run, closed(1), NOW)).toBe(true);
    expect(failsAsClosed(run, closed(0.9), NOW)).toBe(false);
    expect(failsAsClosed({ ...run, startedAt: ago(3) }, closed(5), NOW)).toBe(false);
    expect(failsAsClosed({ ...run, attemptCount: 1 }, closed(5), NOW)).toBe(false);
    expect(failsAsClosed({ ...run, fastLane: true }, closed(5), NOW)).toBe(false);
    expect(failsAsClosed(run, null, NOW)).toBe(false);
  });
});
