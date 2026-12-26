import { describe, expect, it } from "vitest";
import { FAST_LANE_HOLD_MS, runPriority, yieldsToFastLane, type QueuedRun } from "./fast-lane";

const now = new Date("2026-12-23T12:00:00Z");
const q = (over: Partial<QueuedRun> = {}): QueuedRun => ({ id: "fast", fastLane: true, overnightHold: false, queuedAt: now, ...over });
const normal = { id: "normal", fastLane: false };

describe("fast lane ordering", () => {
  it("gives the fast lane the lower (sooner) BullMQ number, and both a number", () => {
    expect(runPriority(true)).toBeLessThan(runPriority(false));
    expect(runPriority(true)).toBeGreaterThan(0);
  });
  it("holds a normal run back while a fast one is queued", () => {
    expect(yieldsToFastLane(normal, [q()], now)).toBe(true);
  });
  it.each([
    ["nothing is queued", []],
    ["the other is normal", [q({ fastLane: false })]],
    ["the fast one is held for tonight", [q({ overnightHold: true })]],
    ["the fast one has been stuck too long", [q({ queuedAt: new Date(now.getTime() - FAST_LANE_HOLD_MS) })]],
  ])("does not when %s", (_name, queued) => {
    expect(yieldsToFastLane(normal, queued, now)).toBe(false);
  });
  it("never holds a fast run back", () => {
    expect(yieldsToFastLane({ id: "a", fastLane: true }, [q()], now)).toBe(false);
  });
});
