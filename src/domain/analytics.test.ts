import { describe, expect, it } from "vitest";
import { computeAnalytics, shareableSummary, weekStart, type AnalyticsApplication, type AnalyticsStep } from "./analytics";

const at = (day: string, minutes = 0) => new Date(new Date(`${day}T12:00:00Z`).getTime() + minutes * 60_000);
const counts = (filled: number, ai: number, you: number) => ({ filled, ai, you, needsYou: 0, total: filled + ai + you });

/** Opened, waited 2 minutes for the user, submitted after 5 minutes in all. */
const run = (day: string): AnalyticsStep[] => [
  { kind: "OPENED", at: at(day) },
  { kind: "WAITING_FOR_YOU", at: at(day, 2) },
  { kind: "RESUMED", at: at(day, 4), acted: true },
  { kind: "SUBMITTED", at: at(day, 5), counts: counts(12, 3, 5) },
];
const app = (over: Partial<AnalyticsApplication> = {}): AnalyticsApplication => ({
  company: "Acme Secret Co", ats: "greenhouse", status: "SUBMITTED", startedAt: at("2026-12-01"), submittedAt: at("2026-12-01", 5),
  resume: "default", attempts: [run("2026-12-01")], reportCounts: null, ...over,
});
const failed = app({
  company: "Globex", ats: "lever", status: "FAILED", submittedAt: null, startedAt: at("2026-12-09"), resume: "tailored",
  attempts: [], reportCounts: { filled: 6, ai: 0, needsYou: 4 },
});

describe("computeAnalytics", () => {
  it("counts weeks, rates, durations, fields and groups", () => {
    const a = computeAnalytics([app(), failed, app({ startedAt: null, status: "QUEUED", attempts: [] })]);
    expect(a.totals).toEqual({ applications: 2, submitted: 1, rate: 0.5 });
    expect(a.weekly).toEqual([{ weekStart: "2026-11-30", started: 1, submitted: 1 }, { weekStart: "2026-12-07", started: 1, submitted: 0 }]);
    expect(a.medianRunMinutes).toBe(3);
    expect(a.fields).toEqual({ automatic: 21, byYou: 9, autoPct: 70, measured: 2, approximate: 1 });
    expect(a.aiAnswers).toBe(3);
    expect(a.byAts.map((g) => [g.ats, g.rate])).toEqual([["greenhouse", 1], ["lever", 0]]);
    expect(a.byResume).toHaveLength(2);
    expect(weekStart(new Date("2026-12-06T23:59:00Z"))).toBe("2026-11-30");
  });

  it("estimates time saved from the stated assumptions minus your own waiting time", () => {
    const a = computeAnalytics([app()], { secondsPerField: 60, overheadSeconds: 600 });
    // 600 + 60 * 20 fields = 30 minutes by hand; 2 minutes of yours.
    expect(a.timeSaved).toMatchObject({ isEstimate: true, estimatedManualHours: 0.5, yourHours: 0, hoursSaved: 0.5, applicationsCounted: 1 });
    expect(a.timeSaved.assumptions).toMatchObject({ secondsPerField: 60, overheadSeconds: 600 });
    expect(a.timeSaved.assumptions.description).toMatch(/^Estimate/);
  });

  it("never goes negative, and ignores waits the user did not act in", () => {
    const long = (acted: boolean) => app({ attempts: [[
      { kind: "OPENED", at: at("2026-12-01") },
      { kind: "WAITING_FOR_YOU", at: at("2026-12-01", 1) },
      { kind: "SUBMITTED", at: at("2026-12-01", 601), acted, counts: counts(10, 0, 0) },
    ]] });
    expect(computeAnalytics([long(true)]).timeSaved.hoursSaved).toBe(0);
    expect(computeAnalytics([long(false)]).timeSaved.yourHours).toBe(0);
    expect(computeAnalytics([long(false)]).timeSaved.hoursSaved).toBe(0.1);
  });

  it("is empty, not invented, with no data", () => {
    const a = computeAnalytics([]);
    expect(a.medianRunMinutes).toBeNull();
    expect(a.fields.autoPct).toBeNull();
    expect(a.timeSaved.hoursSaved).toBe(0);
  });
});

describe("shareableSummary", () => {
  it("holds only aggregates unless companies are asked for", () => {
    const summary = shareableSummary([app(), failed], { secondsPerField: 20, overheadSeconds: 180 });
    expect(Object.keys(summary).sort()).toEqual(["applications", "estimateNote", "fieldsAutoPct", "hoursSavedEstimate", "medianMinutes", "period", "submitted"]);
    expect(JSON.stringify(summary)).not.toMatch(/Acme|Globex|greenhouse|lever/);
    // Measured runs only: the approximate one is left out of the percentage.
    expect(summary.fieldsAutoPct).toBe(75);
    expect(shareableSummary([app(), failed], { secondsPerField: 20, overheadSeconds: 180 }, { includeCompanies: true }).companies).toEqual(["Acme Secret Co"]);
  });
});
