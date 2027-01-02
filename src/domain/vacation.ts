/** Vacation mode: one switch that pauses queueing, runs, paid job checks and notifications. Pure. */
import { localDay } from "./outcomes";

/** `until` is the last day off (YYYY-MM-DD, in the user's zone); null = until switched off. */
export const onVacation = (on: boolean, until: string | null, now: Date, timeZone: string): boolean =>
  on && (until === null || localDay(now, timeZone) <= until);
