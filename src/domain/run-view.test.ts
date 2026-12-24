import { describe, expect, it } from "vitest";
import { formatDuration, groupTimeline, mergeSteps, scheduleReveal, type ViewStep } from "./run-view";
import type { StepKind } from "./run-timeline";

const step = (seq: number, kind: StepKind, seconds = seq, attempt = 1): ViewStep => ({
  attempt, seq, kind, at: new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString(), label: null, counts: null,
});

describe("mergeSteps", () => {
  it("de-duplicates by seq and orders", () => {
    const merged = mergeSteps([step(1, "OPENED"), step(3, "PAGE")], [step(2, "PAGE"), step(3, "PAGE"), step(2, "PAGE")]);
    expect(merged.map((s) => s.seq)).toEqual([1, 2, 3]);
  });
  it("keeps only the newest attempt", () => {
    const merged = mergeSteps([step(1, "OPENED"), step(2, "FAILED")], [step(1, "OPENED", 9, 2)]);
    expect(merged).toEqual([step(1, "OPENED", 9, 2)]);
    expect(mergeSteps(merged, [step(5, "PAGE", 5, 1)])).toBe(merged);
  });
  it("returns the same array when nothing is new", () => {
    const current = [step(1, "OPENED")];
    expect(mergeSteps(current, [step(1, "OPENED")])).toBe(current);
  });
});

describe("groupTimeline", () => {
  it("groups consecutive fields and measures each wait", () => {
    const entries = groupTimeline([
      step(1, "OPENED"), step(2, "FIELD_FILLED"), step(3, "AI_ANSWERED"), step(4, "WAITING_FOR_YOU"),
      step(5, "RESUMED", 34), step(6, "FIELD_FILLED", 35), step(7, "WAITING_FOR_YOU", 36),
    ]);
    expect(entries.map((e) => (e.type === "fields" ? e.fields.length : e.step.kind))).toEqual(["OPENED", 2, "WAITING_FOR_YOU", "RESUMED", 1, "WAITING_FOR_YOU"]);
    expect(entries[2]).toMatchObject({ waitedMs: 30_000, offsetMs: 3000 });
    expect(entries[5]).toMatchObject({ waitedMs: null });
  });
  it("is empty for no steps", () => expect(groupTimeline([])).toEqual([]));
});

describe("scheduleReveal", () => {
  it("staggers a burst and queues the next one behind it", () => {
    const first = scheduleReveal([1, 2, 3], 1000, 0);
    expect(first.delays.map((d) => d.delayMs)).toEqual([0, 150, 300]);
    const second = scheduleReveal([4], 1100, first.busyUntil);
    expect(second.delays).toEqual([{ key: 4, delayMs: 350 }]);
  });
  it("compresses a large burst and never queues far ahead", () => {
    const big = scheduleReveal(Array.from({ length: 100 }, (_, i) => i), 0, 0);
    expect(big.delays.at(-1)!.delayMs).toBeLessThanOrEqual(3000);
    expect(scheduleReveal([1], 0, 60_000).delays[0]!.delayMs).toBe(3000);
  });
  it("shows everything at once with reduced motion", () => {
    expect(scheduleReveal([1, 2], 500, 900, { stepMs: 0 }).delays.map((d) => d.delayMs)).toEqual([0, 0]);
  });
});

describe("formatDuration", () => {
  it("reads in seconds, minutes and hours", () => {
    expect([formatDuration(4000), formatDuration(65_000), formatDuration(3_900_000)]).toEqual(["4 s", "1 min 5 s", "1 h 5 min"]);
  });
});
