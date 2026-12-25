import { runSignal, type RunSignal } from "@/queue/signals";
import type { PageLike } from "./automation/types";

export type HumanOutcome = "RESOLVED" | "RESUME" | "CANCEL" | "TIMEOUT" | "ABORTED" | "RELEASED" | "SUBMITTED" | "MAIL";

export interface WaitDeps {
  /** Blocking read of new signals after `lastId`; returns parsed signals and the new cursor. */
  readSignals(lastId: string, blockMs: number): Promise<{ signals: RunSignal[]; lastId: string }>;
  isResolved(page: PageLike): Promise<boolean>;
  page: PageLike;
  attempt: number;
  timeoutMs: number;
  /** Ends the wait (TIMEOUT) sooner once this long has passed with no activity. `timeoutMs` stays the hard limit. */
  idle?: { ms: number; lastActivityAt(): number };
  /** Asked on every poll. True = the run was parked to free its runner; ends the wait with RELEASED. */
  release?(): Promise<boolean>;
  /** Asked on every poll. True = the emailed code or link was found and handed to the filler. */
  mail?(): Promise<boolean>;
  signal: AbortSignal;
  startId: string;
  pollMs?: number;
  now?: () => number;
  /**
   * A RESUME signal. False = there is nothing to hand back yet (the page to review without a confirmation): the same wait
   * goes on. Absent = every RESUME ends the wait.
   */
  onResume?(): Promise<boolean>;
  /** A SWAP_RESUME signal. Awaited, so two swaps never overlap. */
  onSwapResume?(tailoredResumeId: string): Promise<void>;
  /** A SET_COVER_LETTER signal. Awaited, like a swap. */
  onSetCoverLetter?(signal: Extract<RunSignal, { kind: "SET_COVER_LETTER" }>): Promise<void>;
  /** A SUBMIT_NOW signal. True = the site confirmed the submission, which ends the wait with SUBMITTED. */
  onSubmitNow?(signal: Extract<RunSignal, { kind: "SUBMIT_NOW" }>): Promise<boolean>;
  /** A FILL_FIELD signal (inline fix). Awaited, so the page only ever takes one at a time. */
  onFillField?(signal: Extract<RunSignal, { kind: "FILL_FIELD" }>): Promise<void>;
  /** A FOCUS_FIELD signal (Previous / Next in the live view). Reads the page and scrolls, nothing else. */
  onFocusField?(signal: Extract<RunSignal, { kind: "FOCUS_FIELD" }>): Promise<void>;
  /**
   * The user's answer to a Workday account prompt. Present only on that handoff; true when the choice was accepted
   * (their own run, the tenant the handoff named), which ends the wait like Resume.
   */
  onAccountChoice?(choice: { kind: "CREATE_ACCOUNT" | "USE_SAVED_ACCOUNT"; tenantHost: string; userId: string }): boolean;
}

/**
 * While a human acts, automation is READ-ONLY: it only polls the page and listens for signals. The five exceptions are
 * things the user asked for: a resume swap (SWAP_RESUME), adding an approved cover letter (SET_COVER_LETTER), filling one
 * field they answered (FILL_FIELD), scrolling to one field (FOCUS_FIELD, writes nothing) and pressing Submit (SUBMIT_NOW).
 * Signals for other attempts are ignored.
 */
export async function waitForHuman(d: WaitDeps): Promise<HumanOutcome> {
  const now = d.now ?? Date.now;
  const startedAt = now();
  const deadline = startedAt + d.timeoutMs;
  const idleOver = () => d.idle !== undefined && now() - Math.max(startedAt, d.idle.lastActivityAt()) >= d.idle.ms;
  let lastId = d.startId;
  const pollMs = d.pollMs ?? 2000;

  while (now() < deadline && !idleOver()) {
    if (d.signal.aborted) return "ABORTED";
    const read = await d.readSignals(lastId, pollMs);
    lastId = read.lastId;
    for (const s of read.signals) {
      if (s.attempt !== d.attempt) continue;
      if (s.kind === "CANCEL") return "CANCEL";
      if (s.kind === "RESUME" && (d.onResume === undefined || (await d.onResume()))) return "RESUME";
      if (s.kind === "SWAP_RESUME") await d.onSwapResume?.(s.tailoredResumeId);
      if (s.kind === "FILL_FIELD") await d.onFillField?.(s);
      if (s.kind === "FOCUS_FIELD") await d.onFocusField?.(s);
      if (s.kind === "SET_COVER_LETTER") await d.onSetCoverLetter?.(s);
      if (s.kind === "SUBMIT_NOW" && (await d.onSubmitNow?.(s))) return "SUBMITTED";
      if ((s.kind === "CREATE_ACCOUNT" || s.kind === "USE_SAVED_ACCOUNT") && d.onAccountChoice?.(s)) return "RESUME";
    }
    // After the signals: a Resume or Cancel of the user's own comes first.
    if (await d.mail?.()) return "MAIL";
    try {
      if (await d.isResolved(d.page)) return "RESOLVED";
    } catch {
      /* page may be mid-navigation; try again */
    }
    if (await d.release?.()) return "RELEASED";
  }
  return "TIMEOUT";
}

/** Parse raw XREAD/XRANGE stream entries into signals, skipping anything malformed. */
export function parseSignalEntries(entries: Array<[string, string[]]>): { signals: RunSignal[]; lastId?: string } {
  const signals: RunSignal[] = [];
  let lastId: string | undefined;
  for (const [id, fields] of entries) {
    lastId = id;
    const i = fields.indexOf("data");
    if (i < 0) continue;
    try {
      const parsed = runSignal.safeParse(JSON.parse(fields[i + 1]));
      if (parsed.success) signals.push(parsed.data);
    } catch {
      /* ignore malformed entry */
    }
  }
  return { signals, lastId };
}
