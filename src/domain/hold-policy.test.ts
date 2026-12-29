import { describe, expect, it } from "vitest";
import { keepOpenSeconds, shouldPark, type HoldInput } from "./hold-policy";

const base: HoldInput = {
  now: 1_000_000, waitStartedAt: 1_000_000, activeAt: 1_000_000, viewerSeenAt: null, busy: false, attended: false,
  keepOpenSeconds: 45, parkAfterMinutes: 10,
};
const at = (idleS: number, o: Partial<HoldInput> = {}) => shouldPark({ ...base, ...o, now: base.now + idleS * 1000 });

describe("shouldPark", () => {
  it.each([
    ["inside the grace", 44, {}, false],
    ["past the grace, nobody there", 45, {}, true],
    ["fast lane or opened by the user: 3 minutes", 179, { attended: true }, false],
    ["fast lane past 3 minutes", 180, { attended: true }, true],
    ["said to look good: 10 minutes", 599, { attended: true, approved: true }, false],
    ["said to look good, and nobody came", 600, { attended: true, approved: true }, true],
    ["a longer setting wins over 3 minutes", 200, { attended: true, keepOpenSeconds: 300 }, false],
    ["a submit or mail lookup is under way", 5000, { busy: true }, false],
    ["watched", 300, { viewerSeenAt: base.now + 290_000 }, false],
    ["watched, but idle past the park time", 601, { viewerSeenAt: base.now + 600_000 }, true],
    ["the viewer went away", 300, { viewerSeenAt: base.now + 60_000 }, true],
    ["typing restarts the grace", 100, { activeAt: base.now + 80_000 }, false],
  ] as const)("%s", (_name, idle, over, parked) => {
    expect(at(idle, over)).toBe(parked);
  });
});

describe("keepOpenSeconds", () => {
  it.each([
    [undefined, 45],
    [{ keepOpenSeconds: null, parkAfterMinutes: 10, freeSlotAfterMinutes: 2 }, 45],
    [{ keepOpenSeconds: null, parkAfterMinutes: 10, freeSlotAfterMinutes: 5 }, 300],
    [{ keepOpenSeconds: null, parkAfterMinutes: 30, freeSlotAfterMinutes: 0 }, 1800],
    [{ keepOpenSeconds: null, parkAfterMinutes: 25, freeSlotAfterMinutes: 2 }, 1500],
    [{ keepOpenSeconds: 120, parkAfterMinutes: 25, freeSlotAfterMinutes: 5 }, 120],
  ])("maps %j to %i", (row, seconds) => {
    expect(keepOpenSeconds(row)).toBe(seconds);
  });
});
