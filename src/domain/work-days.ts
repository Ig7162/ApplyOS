/**
 * "The earliest work day": the day a start-date question gets once the saved date has passed. Pure. Never today, a
 * weekend or a U.S. federal holiday (on the day it is observed). Days are YYYY-MM-DD.
 */
const TIME_ZONE = "America/New_York";
const DAY_MS = 86_400_000;

const at = (iso: string): number => Date.parse(`${iso}T00:00:00Z`);
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const weekday = (day: string): number => new Date(at(day)).getUTCDay();
const pad = (n: number): string => String(n).padStart(2, "0");

/** The calendar day in the U.S.: late in the evening it is already tomorrow in UTC. */
export const usDay = (now: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(now);

/** The nth (1-based) `dow` of a month; 0 = the last one. */
function nth(year: number, month: number, dow: number, n: number): string {
  if (n === 0) {
    const last = iso(Date.UTC(year, month, 0));
    return iso(at(last) - ((weekday(last) - dow + 7) % 7) * DAY_MS);
  }
  const first = `${year}-${pad(month)}-01`;
  return iso(at(first) + (((dow - weekday(first) + 7) % 7) + (n - 1) * 7) * DAY_MS);
}

/** A fixed holiday is taken on Friday when it falls on a Saturday, on Monday when it falls on a Sunday. */
function observed(day: string): string {
  const dow = weekday(day);
  return dow === 6 ? iso(at(day) - DAY_MS) : dow === 0 ? iso(at(day) + DAY_MS) : day;
}

function holidays(year: number): Set<string> {
  return new Set([
    observed(`${year}-01-01`), nth(year, 1, 1, 3), nth(year, 2, 1, 3), nth(year, 5, 1, 0), observed(`${year}-06-19`), observed(`${year}-07-04`),
    nth(year, 9, 1, 1), nth(year, 10, 1, 2), observed(`${year}-11-11`), nth(year, 11, 4, 4), observed(`${year}-12-25`),
    // New Year's Day on a Saturday is taken on December 31.
    observed(`${year + 1}-01-01`),
  ]);
}

export function isWorkDay(day: string): boolean {
  const dow = weekday(day);
  return dow !== 0 && dow !== 6 && !holidays(Number(day.slice(0, 4))).has(day);
}

/** The first work day on or after `day`. */
export function workDayFrom(day: string): string {
  let d = day;
  while (!isWorkDay(d)) d = iso(at(d) + DAY_MS);
  return d;
}

/** The first work day after today. */
export const nextWorkDay = (now: Date): string => workDayFrom(iso(at(usDay(now)) + DAY_MS));

/** What a form gets for the saved earliest start date: that day, or the next work day once it has come. */
export function startDay(saved: string, now: Date): string {
  const next = nextWorkDay(now);
  return saved > next ? workDayFrom(saved) : next;
}
