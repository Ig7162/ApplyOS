/** Batch review mode (/review/batch): queue order, position keeping, keys and swipes. Pure. */

export interface BatchEntry {
  id: string;
  kind: "waiting" | "prepared";
  company: string;
  role: string;
  /** When it started waiting for the user. */
  since: Date;
}

interface WaitingSource {
  id: string;
  company: string;
  role: string;
  reason: string | null;
  waitingSince: Date | null;
}

interface PreparedSource {
  id: string;
  company: string;
  role: string;
  preparedAt: Date;
}

/** FINAL_REVIEW handoffs and prepared applications in one list, oldest first. */
export function mergeBatch(waiting: readonly WaitingSource[], prepared: readonly PreparedSource[]): BatchEntry[] {
  const all: BatchEntry[] = [
    ...waiting
      .filter((w) => w.reason === "FINAL_REVIEW")
      .map(({ id, company, role, waitingSince }) => ({ id, company, role, kind: "waiting" as const, since: waitingSince ?? new Date(0) })),
    ...prepared.map(({ id, company, role, preparedAt }) => ({ id, company, role, kind: "prepared" as const, since: preparedAt })),
  ];
  return all.sort((a, b) => a.since.getTime() - b.since.getTime() || a.id.localeCompare(b.id));
}

/** Where to be after the list changed: the same card, else whatever now sits where it was. -1 when empty. */
export function currentIndex(ids: readonly string[], currentId: string | null, lastIndex: number): number {
  if (ids.length === 0) return -1;
  const found = currentId === null ? -1 : ids.indexOf(currentId);
  if (found >= 0) return found;
  return Math.min(Math.max(lastIndex, 0), ids.length - 1);
}

/** Next or previous card, wrapping, so skipped cards come round again. */
export function stepIndex(index: number, delta: 1 | -1, length: number): number {
  return length === 0 ? -1 : (index + delta + length) % length;
}

export type BatchCommand = "next" | "prev" | "open" | "discard";

export interface KeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat: boolean;
  /** Focus is in a text box or other control that takes typing. */
  typing: boolean;
}

const KEYS: Readonly<Record<string, BatchCommand>> = { j: "next", k: "prev", o: "open", d: "discard" };

export function keyCommand(e: KeyInput): BatchCommand | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.typing) return null;
  const command = KEYS[e.key.toLowerCase()] ?? null;
  // Holding a key may move through cards, never open or discard again and again.
  if (e.repeat && (command === "open" || command === "discard")) return null;
  return command;
}

export const SWIPE_MIN_PX = 60;

/** Swipe left = next, right = previous. Mostly vertical movement is scrolling. */
export function swipeCommand(dx: number, dy: number): "next" | "prev" | null {
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return null;
  return dx < 0 ? "next" : "prev";
}
