/**
 * Overnight batch mode, pure rules: the window in the user's time zone, the settings and the morning summary wording.
 * The window is wall-clock time, so it follows daylight saving by itself; [start, end) and it may cross midnight.
 */
import { z } from "zod";
import { turnText, turnTotal, type TurnCounts } from "./turn";

export const OVERNIGHT_SOURCES = ["queued", "queued_and_matches"] as const;
export type OvernightSource = (typeof OVERNIGHT_SOURCES)[number];

export interface OvernightSettings {
  enabled: boolean;
  /** Minutes after local midnight. */
  startMinute: number;
  endMinute: number;
  timeZone: string;
  maxPerNight: number;
  source: OvernightSource;
  fitThreshold: number;
  /** How many of the night's applications may be queued or running at once. The server's limits still apply. */
  parallel: number;
}

export const OVERNIGHT_DEFAULTS: Readonly<OvernightSettings> = {
  enabled: false,
  startMinute: 23 * 60,
  endMinute: 7 * 60,
  timeZone: "America/New_York",
  maxPerNight: 10,
  source: "queued",
  fitThreshold: 80,
  parallel: 2,
};

export function isTimeZone(value: string): boolean {
  if (value !== "UTC" && !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** "23:00" -> 1380. */
const clockTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 23:00")
  .transform((v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3)));

export const formatClock = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

export const overnightSettingsSchema = z
  .object({
    enabled: z.boolean(),
    start: clockTime,
    end: clockTime,
    timeZone: z.string().max(64).refine(isTimeZone, "Unknown time zone"),
    maxPerNight: z.coerce.number().int().min(1).max(50),
    source: z.enum(OVERNIGHT_SOURCES),
    fitThreshold: z.coerce.number().int().min(0).max(100),
    parallel: z.coerce.number().int().min(1).max(20),
  })
  .refine((s) => s.start !== s.end, { message: "Start and end must differ", path: ["end"] })
  .transform(({ start, end, ...rest }): OvernightSettings => ({ ...rest, startMinute: start, endMinute: end }));

type Window = Pick<OvernightSettings, "startMinute" | "endMinute" | "timeZone">;

function localTime(now: Date, timeZone: string): { day: string; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, minute: Number(get("hour")) * 60 + Number(get("minute")) };
}

const dayBefore = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** The night `now` falls in, named by the local date its window started; null outside the window. */
export function nightOf(w: Window, now: Date): string | null {
  const { day, minute } = localTime(now, w.timeZone);
  if (w.startMinute < w.endMinute) return minute >= w.startMinute && minute < w.endMinute ? day : null;
  if (minute >= w.startMinute) return day;
  return minute < w.endMinute ? dayBefore(day) : null;
}

/**
 * Inside the window a handoff parks the form at once instead of waiting, so the night keeps moving. Not for a run the
 * user is attending (they answered it, or opened it from a prepared one): that one waits for them as usual.
 */
export function parksAtHandoff(s: Window & { enabled: boolean }, now: Date, attended: boolean): boolean {
  return s.enabled && !attended && nightOf(s, now) !== null;
}

/** Counts only: nothing here names a company or a role. */
export interface NightCounts {
  filled: number;
  submitted: number;
  needsYou: number;
  prepared: number;
  failed: number;
}

/** The counts, and what each one still needs. Only while the applications can be looked at: a stored night has the counts. */
export interface NightReport extends NightCounts {
  turn: TurnCounts;
  /** Failed, or parked where nothing more can be done. */
  unfinished: number;
  /** Submit was pressed and nothing confirmed it. */
  unsure: number;
}

/** "2 submitted, 7 ready, 3 need an answer, 1 didn't finish". */
function nightParts(c: NightCounts | NightReport): string[] {
  const waiting = "turn" in c ? turnText(c.turn) : c.needsYou > 0 ? `${c.needsYou} waiting for you` : "";
  const unfinished = "turn" in c ? c.unfinished : c.failed;
  return [
    c.submitted > 0 ? `${c.submitted} submitted` : "",
    waiting,
    "turn" in c && c.unsure > 0 ? `${c.unsure} may have been sent` : "",
    unfinished > 0 ? `${unfinished} didn't finish` : "",
  ].filter((part) => part !== "");
}

export function summaryText(c: NightCounts | NightReport): string {
  return `Overnight: ${nightParts(c).join(", ") || "nothing was filled"}`;
}

/** The notification's words: what waits comes first. */
export function morningText(c: NightReport): string {
  const parts = nightParts({ ...c, submitted: 0 });
  return [...parts, ...(c.submitted > 0 ? [`${c.submitted} submitted`] : [])].join(", ");
}

export const hasTurn = (c: NightReport): boolean => turnTotal(c.turn) > 0;
