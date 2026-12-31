/**
 * "Never wait": how long a run keeps its browser open for the user before it saves its place and closes. Pure, and the
 * only timer of a human wait besides the hard limit (HUMAN_WAIT_TIMEOUT_MS) and overnight mode, which parks at once.
 * A run with a Submit press on record is never parked, whatever this says.
 */
import { z } from "zod";

export const DEFAULT_KEEP_OPEN_SECONDS = 45;
/** The user is waiting on this one ("Do it now", or they opened it themselves). */
export const ATTENDED_GRACE_SECONDS = 180;
/** "Looks good" on a saved form: the user is going through the others, and comes back to press Submit. */
export const APPROVED_GRACE_SECONDS = 600;
/** A viewer or question screen last heard from this long ago is gone. */
export const VIEWER_FRESH_MS = 30_000;
export const KEEP_OPEN_CHOICES = [45, 120, 300, 600, 1800] as const;
export const keepOpenSchema = z.coerce.number().int().min(30).max(3600);

/**
 * The one setting. Unset, it follows the two settings it replaces: the old defaults (park after 10 min, free the slot
 * after 2) become the new default; a changed "free the slot" time, else a changed park time, is kept.
 */
export function keepOpenSeconds(s: { keepOpenSeconds: number | null; parkAfterMinutes: number; freeSlotAfterMinutes: number | null } | undefined): number {
  if (!s) return DEFAULT_KEEP_OPEN_SECONDS;
  if (s.keepOpenSeconds !== null) return s.keepOpenSeconds;
  const free = s.freeSlotAfterMinutes ?? 0;
  if (free > 0 && free !== 2) return free * 60;
  return s.parkAfterMinutes === 10 ? DEFAULT_KEEP_OPEN_SECONDS : s.parkAfterMinutes * 60;
}

export interface HoldInput {
  /** All epoch ms. */
  now: number;
  waitStartedAt: number;
  /** The last change on the form, live-view input or request of the user's. */
  activeAt: number;
  /** The last sign of a connected live view or an in-use question screen. Null = none. */
  viewerSeenAt: number | null;
  /** A submit or a mail lookup is under way. */
  busy: boolean;
  /** Fast lane, or a run the user opened themselves. */
  attended: boolean;
  /** The user said the saved form looks good and is coming back to submit it. */
  approved?: boolean;
  keepOpenSeconds: number;
  /** The longest presence alone holds a browser (`park_after_minutes`). */
  parkAfterMinutes: number;
  /** How long one "second" lasts (tests shorten it). */
  secondMs?: number;
}

export function shouldPark(i: HoldInput): boolean {
  if (i.busy) return false;
  const second = i.secondMs ?? 1000;
  const least = i.approved ? APPROVED_GRACE_SECONDS : i.attended ? ATTENDED_GRACE_SECONDS : 0;
  const grace = Math.max(i.keepOpenSeconds, least) * second;
  const idle = i.now - Math.max(i.waitStartedAt, i.activeAt);
  if (idle < grace) return false;
  const present = i.viewerSeenAt !== null && i.now - i.viewerSeenAt < VIEWER_FRESH_MS;
  return !(present && idle < Math.max(i.parkAfterMinutes * 60 * second, grace));
}
