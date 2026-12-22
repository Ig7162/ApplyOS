/** How new a posting is. Pure. */

export const FRESH_WINDOW_MS = 24 * 60 * 60_000;
export const STALE_AFTER_MS = 30 * 24 * 60 * 60_000;
/** A board clock slightly ahead of ours is fine; a date further in the future is not believed. */
const CLOCK_SKEW_MS = 10 * 60_000;
const OLDEST_BELIEVED = Date.UTC(2000, 0, 1);

export interface PostingTimes {
  /** Greenhouse first_published, Lever createdAt, Ashby publishedAt. */
  readonly postedAt: Date | null;
  readonly atsUpdatedAt: Date | null;
  readonly firstSeenAt: Date;
}

export interface Freshness {
  readonly at: Date;
  /** False when the board gave no usable date, so `at` is only when ApplyOS first saw it. */
  readonly fromAts: boolean;
}

const reliable = (d: Date | null, now: Date): d is Date =>
  d !== null && d.getTime() >= OLDEST_BELIEVED && d.getTime() <= now.getTime() + CLOCK_SKEW_MS;

/** The earliest reliable time: a posting cannot be newer than when we first saw it. */
export function freshnessOf(times: PostingTimes, now: Date): Freshness {
  const ats = [times.postedAt, times.atsUpdatedAt].filter((d) => reliable(d, now));
  const at = Math.min(times.firstSeenAt.getTime(), ...ats.map((d) => d.getTime()));
  return { at: new Date(at), fromAts: ats.length > 0 };
}

export function relativeTime(at: Date, now: Date): string {
  const mins = Math.max(0, Math.floor((now.getTime() - at.getTime()) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 48 * 60) return `${Math.floor(mins / 60)} h ago`;
  return `${Math.floor(mins / 1440)} days ago`;
}

export function postedLabel(f: Freshness, now: Date): string {
  return `${f.fromAts ? "posted" : "first seen"} ${relativeTime(f.at, now)}`;
}
