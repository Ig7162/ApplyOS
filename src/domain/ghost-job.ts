/** "Probably a ghost job": a role listed for a long time, or taken down and put up again. Pure; it only labels. */

export const GHOST_TAG = "Probably a ghost job";
const LONG_OPEN_DAYS = 60;
const REPOSTS = 2;
const GAP_DAYS = 3;
const LOOK_BACK_DAYS = 365;
const DAY_MS = 86_400_000;

/** One posting of the same role at the same company and place. */
export interface RoleCopy {
  listedAt: Date;
  closedAt: Date | null;
}

export function ghostReason(copies: readonly RoleCopy[], now: Date): string | null {
  const recent = copies
    .filter((c) => c.closedAt === null || now.getTime() - c.closedAt.getTime() <= LOOK_BACK_DAYS * DAY_MS)
    .sort((a, b) => a.listedAt.getTime() - b.listedAt.getTime());
  const open = recent.filter((c) => c.closedAt === null);
  if (open.length === 0) return null;

  let reposts = 0;
  // The latest day any earlier copy was still up; null while one still is.
  let downSince: number | null = null;
  recent.forEach((c, i) => {
    if (i > 0 && downSince !== null && c.listedAt.getTime() - downSince >= GAP_DAYS * DAY_MS) reposts += 1;
    const end = c.closedAt?.getTime() ?? null;
    downSince = i === 0 ? end : downSince === null || end === null ? null : Math.max(downSince, end);
  });
  if (reposts >= REPOSTS) return `Taken down and reposted ${reposts} times.`;

  const days = Math.floor((now.getTime() - Math.min(...open.map((c) => c.listedAt.getTime()))) / DAY_MS);
  return days >= LONG_OPEN_DAYS ? `Open for ${days} days.` : null;
}
