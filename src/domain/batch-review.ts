/** Batch review mode (/review/batch): queue order, position keeping, keys and swipes. Pure. */
import { accountNeed, type WorkdayAccountStatus } from "./workday-account";
import type { HumanReason } from "./application-transition";
import { preparedEnding } from "./ending";
import { nightOf } from "./overnight";
import { isFilledForm, waitingEnding } from "./turn";

type Window = Parameters<typeof nightOf>[0];

export interface BatchEntry {
  id: string;
  kind: "waiting" | "prepared";
  company: string;
  role: string;
  /** When it started waiting for the user. */
  since: Date;
}

interface WaitingSource extends Pick<Parameters<typeof waitingEnding>[0], "counts" | "proof"> {
  id: string;
  company: string;
  role: string;
  reason: HumanReason | null;
  waitingSince: Date | null;
}

interface PreparedSource {
  id: string;
  company: string;
  role: string;
  preparedAt: Date;
  reason?: HumanReason | null;
  filled?: number | undefined;
  needs?: readonly string[];
  notes?: readonly string[];
  postingClosed?: boolean;
  archived?: boolean;
  sent?: boolean;
}

/** Every filled form (domain/turn.ts): open final reviews and saved applications in one list, oldest first. */
export function mergeBatch(waiting: readonly WaitingSource[], prepared: readonly PreparedSource[]): BatchEntry[] {
  const all: BatchEntry[] = [
    ...waiting
      .filter((w) => isFilledForm({ mode: "waiting", reason: w.reason, ending: waitingEnding({ ...w, counts: w.counts ?? null }), filled: w.counts ? w.counts.filled + w.counts.ai : undefined }))
      .map(({ id, company, role, waitingSince }) => ({ id, company, role, kind: "waiting" as const, since: waitingSince ?? new Date(0) })),
    ...prepared
      .filter((p) => {
        const reason = p.reason ?? null;
        const { ending } = preparedEnding({ reason, needs: p.needs ?? [], notes: p.notes ?? [], postingClosed: p.postingClosed ?? false, filled: p.filled });
        return isFilledForm({ mode: "prepared", reason, ending, filled: p.filled, postingClosed: p.postingClosed, archived: p.archived, sent: p.sent });
      })
      .map(({ id, company, role, preparedAt }) => ({ id, company, role, kind: "prepared" as const, since: preparedAt })),
  ];
  return all.sort((a, b) => a.since.getTime() - b.since.getTime() || a.id.localeCompare(b.id));
}

export type BatchSort = "morning" | "oldest";

const DAY_MS = 24 * 60 * 60_000;

/** Parked during an overnight window in the last day. */
export function isFromLastNight(w: Window & { enabled: boolean }, preparedAt: Date, now: Date): boolean {
  return w.enabled && now.getTime() - preparedAt.getTime() < DAY_MS && nightOf(w, preparedAt) !== null;
}

export interface RankInput extends BatchEntry {
  /** Null when the job feed does not know the posting. */
  fit: number | null;
  posting: { postedAt: Date | null; lastSeenAt: Date; closed: boolean } | null;
  /** 2 = only Submit is left, 1 = filled but not checked, 0 = something is still to do on it. */
  done?: 0 | 1 | 2;
  /** How soon the posting is likely to close, 0-100 (domain/closing-soon.ts). Breaks ties only. */
  urgency?: number | null;
}

/** An open posting still listed lately but posted long ago may close soon: a few points on top of fit. */
export function closingSoonBoost(posting: RankInput["posting"], now: Date): number {
  if (!posting || posting.closed || !posting.postedAt || now.getTime() - posting.lastSeenAt.getTime() > 2 * DAY_MS) return 0;
  const days = (now.getTime() - posting.postedAt.getTime()) / DAY_MS;
  return days >= 21 ? 10 : days >= 14 ? 5 : 0;
}

/** An unknown fit counts as middling. */
const UNKNOWN_FIT = 50;

/** Closed postings last; then what is nearest to done, so the first card is one to send; then fit plus the closing-soon points; then likely to close sooner; then oldest. */
export function morningStack<T extends RankInput>(cards: readonly T[], now: Date): T[] {
  const rank = (c: T) => (c.fit ?? UNKNOWN_FIT) + closingSoonBoost(c.posting, now);
  return [...cards].sort(
    (a, b) =>
      Number(a.posting?.closed ?? false) - Number(b.posting?.closed ?? false) ||
      (b.done ?? 0) - (a.done ?? 0) ||
      rank(b) - rank(a) ||
      (b.urgency ?? 0) - (a.urgency ?? 0) ||
      a.since.getTime() - b.since.getTime() ||
      a.id.localeCompare(b.id),
  );
}

/** What is left for the user, in plain words. */
export function whatsLeft(reason: HumanReason | null, needs: readonly string[], savedAccount?: WorkdayAccountStatus): string {
  const need = accountNeed(reason, savedAccount);
  if (need) return need;
  if (reason === "CAPTCHA") return "CAPTCHA to solve";
  if (reason === "LOGIN_REQUIRED") return "Sign-in needed";
  if (reason === "WORKDAY_ACCOUNT") return "Workday account to approve";
  if (needs.length > 0) return needs.length === 1 ? "1 question" : `${needs.length} questions`;
  return reason === "UNKNOWN_FIELD" ? "Questions to answer" : "Final review";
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

export type BatchCommand = "next" | "prev" | "open" | "approve" | "discard";

export interface KeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat: boolean;
  /** Focus is in a text box or other control that takes typing. */
  typing: boolean;
}

const KEYS: Readonly<Record<string, BatchCommand>> = { j: "next", k: "prev", o: "open", g: "approve", d: "discard" };

export function keyCommand(e: KeyInput): BatchCommand | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.typing) return null;
  const command = KEYS[e.key.toLowerCase()] ?? null;
  // Holding a key may move through cards, never act on one after the other.
  if (e.repeat && command !== "next" && command !== "prev") return null;
  return command;
}

export const SWIPE_MIN_PX = 60;

/** Swipe left = next, right = previous. Mostly vertical movement is scrolling. */
export function swipeCommand(dx: number, dy: number): "next" | "prev" | null {
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return null;
  return dx < 0 ? "next" : "prev";
}
