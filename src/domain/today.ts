/**
 * What Today says around its list: "Since you were gone", what was done today and the first-week steps. Pure. Counts
 * only: nothing here names a company or a person.
 */
import type { Ending } from "./ending";

/** A look this long after the last one is a new visit. Shorter gaps (refreshes, a page and back) are the same one. */
export const VISIT_GAP_MS = 30 * 60_000;

export interface VisitMarks {
  seenAt: Date | null;
  /** Where the current visit's news begins. Null on the first visit. */
  sinceAt: Date | null;
}

export function visitWindow(stored: VisitMarks, now: Date): { since: Date | null; next: VisitMarks } {
  const fresh = stored.seenAt !== null && now.getTime() - stored.seenAt.getTime() > VISIT_GAP_MS;
  const since = fresh ? stored.seenAt : stored.sinceAt;
  return { since, next: { seenAt: now, sinceAt: since } };
}

export interface SinceCounts {
  matches: number;
  filled: number;
  needsYou: number;
  failed: number;
}

export interface SinceItem {
  text: string;
  href: string;
}

/** What changed after `since`: forms that reached the user, by where each stands now, and runs that ended without one. */
export function countSince(
  since: Date,
  matches: number,
  forms: ReadonlyArray<{ ending: Ending | null; at: Date | null }>,
  failed: readonly Date[],
): SinceCounts {
  const fresh = (at: Date | null) => at !== null && at > since;
  const of = (endings: readonly Ending[]) => forms.filter((f) => fresh(f.at) && f.ending !== null && endings.includes(f.ending)).length;
  return { matches, filled: of(["READY", "CHECK"]), needsYou: of(["ANSWER", "SIGN_IN"]), failed: failed.filter(fresh).length };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function sinceItems(c: SinceCounts): SinceItem[] {
  return [
    { n: c.matches, text: count(c.matches, "new job", "new jobs"), href: "/jobs?tab=all" },
    { n: c.filled, text: count(c.filled, "form filled", "forms filled"), href: "/review/batch" },
    { n: c.needsYou, text: count(c.needsYou, "needs you", "need you"), href: "/applications?status=needs-you" },
    { n: c.failed, text: `${c.failed} didn't finish`, href: "/applications?status=failed" },
  ].flatMap(({ n, text, href }) => (n > 0 ? [{ text, href }] : []));
}

const parts = (at: Date, timeZone: string): number => {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(p.find((x) => x.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
};

/** Midnight that began `now`'s day in this time zone. */
export function startOfDay(now: Date, timeZone: string): Date {
  const offset = (at: Date) => parts(at, timeZone) - Math.floor(at.getTime() / 1000) * 1000;
  const local = new Date(parts(now, timeZone));
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  // The offset at midnight can differ from the one now (a clock change).
  const guess = new Date(midnight - offset(now));
  return new Date(midnight - offset(guess));
}

export interface DoneToday {
  submitted: number;
  filled: number;
  added: number;
}

export function doneTodayText(d: DoneToday): string {
  return [
    d.submitted > 0 && `${d.submitted} submitted`,
    d.filled > 0 && count(d.filled, "form filled", "forms filled"),
    d.added > 0 && count(d.added, "job added", "jobs added"),
  ].filter(Boolean).join(" · ");
}

export type FirstWeekId = "resume" | "basics" | "search" | "queued" | "reviewed" | "alerts";

/** `alerts` null = this server cannot send them, so the step is not asked. */
export type FirstWeekFacts = Record<Exclude<FirstWeekId, "alerts">, boolean> & { alerts: boolean | null };

const STEPS: ReadonlyArray<{ id: FirstWeekId; title: string; href: string }> = [
  { id: "resume", title: "Add your resume", href: "/profile?tab=experience" },
  { id: "basics", title: "Fill in your name, email and phone", href: "/profile" },
  { id: "search", title: "Save a job search", href: "/jobs" },
  { id: "queued", title: "Queue your first job", href: "/applications" },
  { id: "reviewed", title: "Review and submit a form", href: "/review/batch" },
  { id: "alerts", title: "Turn on phone alerts", href: "/profile?tab=automation#phone" },
];

export interface FirstWeek {
  items: Array<{ id: FirstWeekId; title: string; href: string; done: boolean }>;
  done: number;
}

/** Null = nothing left to show. */
export function firstWeek(facts: FirstWeekFacts): FirstWeek | null {
  const items = STEPS.flatMap((s) => {
    const done = facts[s.id];
    return done === null ? [] : [{ ...s, done }];
  });
  const done = items.filter((i) => i.done).length;
  return done === items.length ? null : { items, done };
}
