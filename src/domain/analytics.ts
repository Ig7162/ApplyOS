/**
 * Personal application analytics. Pure. Everything is counted from what was recorded; the one exception is "time saved",
 * which is an ESTIMATE and always travels with its assumptions.
 */
import { z } from "zod";
import { RUN_END_KINDS, waitingMs, type StepCounts, type StepKind } from "./run-timeline";

export const timeAssumptionsSchema = z.object({
  secondsPerField: z.number().int().min(1).max(600),
  overheadSeconds: z.number().int().min(0).max(3600),
});
export type TimeAssumptions = z.infer<typeof timeAssumptionsSchema>;
export const DEFAULT_TIME_ASSUMPTIONS: TimeAssumptions = { secondsPerField: 20, overheadSeconds: 180 };

export interface AnalyticsStep {
  kind: StepKind;
  at: Date;
  counts?: StepCounts | null;
  acted?: boolean | null;
}
export interface AnalyticsApplication {
  company: string;
  ats: string;
  status: string;
  startedAt: Date | null;
  submittedAt: Date | null;
  resume: "default" | "tailored";
  /** Each attempt's steps in order, oldest attempt first. */
  attempts: AnalyticsStep[][];
  /** The stored review counts (kept 30 days): used only where there are no steps. */
  reportCounts: { filled: number; ai: number; needsYou: number } | null;
}
export interface Period {
  from?: Date | undefined;
  /** Exclusive. */
  to?: Date | undefined;
}

export interface Rate {
  applications: number;
  submitted: number;
  /** 0..1. */
  rate: number;
}

export interface Analytics {
  period: { from: string | null; to: string | null };
  /** `applications` = runs that started in the period. */
  totals: Rate;
  weekly: Array<{ weekStart: string; started: number; submitted: number }>;
  /** Median time a run spent working, waits for you excluded. Null without recorded runs. */
  medianRunMinutes: number | null;
  fields: {
    automatic: number;
    byYou: number;
    autoPct: number | null;
    /** Applications these numbers cover. */
    measured: number;
    /** Of those, older ones counted from the review report, where fields you typed cannot be told apart. */
    approximate: number;
  };
  aiAnswers: number;
  byAts: Array<Rate & { ats: string }>;
  byResume: Array<Rate & { resume: "default" | "tailored" }>;
  timeSaved: {
    isEstimate: true;
    hoursSaved: number;
    estimatedManualHours: number;
    /** Measured: time runs spent waiting in which you acted (includes any delay before you got to it). */
    yourHours: number;
    /** Submitted applications with recorded runs; the only ones counted. */
    applicationsCounted: number;
    assumptions: TimeAssumptions & { description: string };
  };
}

const rate = (list: readonly AnalyticsApplication[]): Rate => {
  const submitted = list.filter((a) => a.status === "SUBMITTED").length;
  return { applications: list.length, submitted, rate: list.length === 0 ? 0 : submitted / list.length };
};

/** The Monday (UTC) of a date's week, as YYYY-MM-DD. */
export function weekStart(date: Date): string {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Working time of a finished attempt that got as far as the form. */
function workTime(steps: readonly AnalyticsStep[]): number | null {
  const first = steps[0];
  const end = steps.findLast((s) => RUN_END_KINDS.has(s.kind));
  if (!first || !end || !(end.counts && end.counts.total > 0)) return null;
  return Math.max(0, end.at.getTime() - first.at.getTime() - waitingMs(steps));
}

/** Fields of the newest attempt that recorded any. */
function fieldsOf(a: AnalyticsApplication): { automatic: number; byYou: number; ai: number; approximate: boolean } | null {
  for (let i = a.attempts.length - 1; i >= 0; i--) {
    const end = a.attempts[i]!.findLast((s) => RUN_END_KINDS.has(s.kind) && (s.counts?.total ?? 0) > 0);
    if (end?.counts) {
      const c = end.counts;
      // Fields still empty at the end are not counted: only what was seen filled.
      return { automatic: c.filled + c.ai, byYou: c.you ?? 0, ai: c.ai, approximate: false };
    }
  }
  const r = a.reportCounts;
  if (!r || r.filled + r.ai + r.needsYou === 0) return null;
  return { automatic: r.filled + r.ai, byYou: r.needsYou, ai: r.ai, approximate: true };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function computeAnalytics(
  all: readonly AnalyticsApplication[],
  assumptions: TimeAssumptions = DEFAULT_TIME_ASSUMPTIONS,
  period: Period = {},
): Analytics {
  const apps = all.filter(
    (a) => a.startedAt !== null && (!period.from || a.startedAt >= period.from) && (!period.to || a.startedAt < period.to),
  );
  const weeks = new Map<string, { started: number; submitted: number }>();
  const week = (d: Date) => {
    const key = weekStart(d);
    const value = weeks.get(key) ?? { started: 0, submitted: 0 };
    weeks.set(key, value);
    return value;
  };

  const fields = { automatic: 0, byYou: 0, measured: 0, approximate: 0 };
  let aiAnswers = 0;
  let manualMs = 0;
  let yourMs = 0;
  let savedMs = 0;
  let counted = 0;
  const durations: number[] = [];

  for (const a of apps) {
    week(a.startedAt!).started += 1;
    if (a.status === "SUBMITTED") week(a.submittedAt ?? a.startedAt!).submitted += 1;
    for (const steps of a.attempts) {
      const t = workTime(steps);
      if (t !== null) durations.push(t);
    }
    const f = fieldsOf(a);
    if (!f) continue;
    fields.automatic += f.automatic;
    fields.byYou += f.byYou;
    fields.measured += 1;
    if (f.approximate) fields.approximate += 1;
    aiAnswers += f.ai;
    // Without steps there is no record of the user's own time, so nothing can be claimed for it.
    if (a.status !== "SUBMITTED" || f.approximate) continue;
    const manual = (assumptions.overheadSeconds + assumptions.secondsPerField * (f.automatic + f.byYou)) * 1000;
    const yours = a.attempts.reduce((sum, steps) => sum + waitingMs(steps, true), 0);
    manualMs += manual;
    yourMs += yours;
    // A long wait never turns one application's saving negative.
    savedMs += Math.max(0, manual - yours);
    counted += 1;
  }

  const groups = <K extends string>(key: (a: AnalyticsApplication) => K) => {
    const map = new Map<K, AnalyticsApplication[]>();
    for (const a of apps) map.set(key(a), [...(map.get(key(a)) ?? []), a]);
    return [...map].sort((x, y) => y[1].length - x[1].length);
  };
  const medianMs = median(durations);
  const totalFields = fields.automatic + fields.byYou;

  return {
    period: { from: period.from?.toISOString() ?? null, to: period.to?.toISOString() ?? null },
    totals: rate(apps),
    weekly: [...weeks].sort(([a], [b]) => a.localeCompare(b)).map(([start, v]) => ({ weekStart: start, ...v })),
    medianRunMinutes: medianMs === null ? null : round1(medianMs / 60_000),
    fields: { ...fields, autoPct: totalFields === 0 ? null : Math.round((fields.automatic / totalFields) * 100) },
    aiAnswers,
    byAts: groups((a) => a.ats).map(([ats, list]) => ({ ats, ...rate(list) })),
    byResume: groups((a) => a.resume).map(([resume, list]) => ({ resume, ...rate(list) })),
    timeSaved: {
      isEstimate: true,
      hoursSaved: round1(savedMs / 3_600_000),
      estimatedManualHours: round1(manualMs / 3_600_000),
      yourHours: round1(yourMs / 3_600_000),
      applicationsCounted: counted,
      assumptions: {
        ...assumptions,
        description: `Estimate: filling by hand takes ${assumptions.secondsPerField} seconds per field plus ${assumptions.overheadSeconds} seconds per application, minus the time runs waited on you. Submitted applications only.`,
      },
    },
  };
}

/** Numbers safe to post publicly: aggregates only, and company names only when asked for in this call. */
export interface ShareableSummary {
  period: Analytics["period"];
  applications: number;
  submitted: number;
  /** Median minutes a run spent working (not counting waits). */
  medianMinutes: number | null;
  hoursSavedEstimate: number;
  /** Share of fields filled without you, from recorded runs only. */
  fieldsAutoPct: number | null;
  estimateNote: string;
  companies?: string[];
}

export function shareableSummary(
  all: readonly AnalyticsApplication[],
  assumptions: TimeAssumptions,
  opts: Period & { includeCompanies?: boolean | undefined } = {},
): ShareableSummary {
  const full = computeAnalytics(all, assumptions, opts);
  // Only precisely measured runs go into a public number.
  const measured = computeAnalytics(all.map((a) => ({ ...a, reportCounts: null })), assumptions, opts);
  const inPeriod = (a: AnalyticsApplication) =>
    a.status === "SUBMITTED" && a.startedAt !== null && (!opts.from || a.startedAt >= opts.from) && (!opts.to || a.startedAt < opts.to);
  return {
    period: full.period,
    applications: full.totals.applications,
    submitted: full.totals.submitted,
    medianMinutes: full.medianRunMinutes,
    hoursSavedEstimate: measured.timeSaved.hoursSaved,
    fieldsAutoPct: measured.fields.autoPct,
    estimateNote: measured.timeSaved.assumptions.description,
    ...(opts.includeCompanies ? { companies: [...new Set(all.filter(inPeriod).map((a) => a.company))].sort() } : {}),
  };
}
