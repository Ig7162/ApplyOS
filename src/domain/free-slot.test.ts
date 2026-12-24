import { describe, expect, it } from "vitest";
import { freeSlotAfterSchema, idleLongEnough, shouldFreeSlot } from "./free-slot";

const MIN = 60_000;
const base = {
  afterMinutes: 2 as number | null, now: 10 * MIN, waitStartedAt: 0, formActiveAt: 0, controlInputAt: null as number | null,
  slotBlocked: true, otherClaimable: true, submitPressed: false,
};

describe("free the slot", () => {
  it("parks an idle wait that is in another run's way", () => {
    expect(shouldFreeSlot(base)).toBe(true);
    expect(shouldFreeSlot({ ...base, now: 2 * MIN })).toBe(true);
    expect(shouldFreeSlot({ ...base, now: 2 * MIN - 1 })).toBe(false);
  });

  it("counts from the last sign of the user", () => {
    expect(idleLongEnough({ ...base, waitStartedAt: 9 * MIN })).toBe(false);
    expect(idleLongEnough({ ...base, formActiveAt: 9 * MIN })).toBe(false);
    expect(idleLongEnough({ ...base, controlInputAt: 9 * MIN })).toBe(false);
    expect(idleLongEnough({ ...base, controlInputAt: 7 * MIN })).toBe(true);
  });

  it("never parks when off, when nothing is waiting, or after a Submit press", () => {
    for (const over of [{ afterMinutes: null }, { afterMinutes: 0 }, { slotBlocked: false }, { otherClaimable: false }, { submitPressed: true }]) {
      expect(shouldFreeSlot({ ...base, ...over })).toBe(false);
    }
  });

  it("accepts 0 to 30 minutes", () => {
    expect(["0", "1", "30"].map((v) => freeSlotAfterSchema.parse(v))).toEqual([0, 1, 30]);
    for (const bad of ["-1", "31", "1.5", "x"]) expect(freeSlotAfterSchema.safeParse(bad).success).toBe(false);
  });
});
