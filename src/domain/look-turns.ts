/**
 * Fair turns between reading forms and filling them, on shared runners. Pure state, one per worker process (the same
 * scope as the serialized slot claim it is consulted from). Without it, back-to-back queued runs never leave an idle
 * moment and no form is ever read ahead.
 */

/** A read that has waited this long since it was asked for takes the next free runner ahead of ordinary runs. */
export const LOOK_DUE_AFTER_MS = 2 * 60_000;
/** How long a free runner is kept for a due read that does not come for it (its job is asleep or dead). */
export const LOOK_HOLD_MS = 20_000;
/** Between two ordinary runs: at most this many reads in a row, and no new one after this long spent reading. */
export const MAX_LOOKS_IN_ROW = 2;
export const MAX_LOOK_STREAK_MS = 3 * 60_000;
/** A due read looks again this soon; a run that stood aside for one looks again a little later. */
export const DUE_LOOK_RECHECK_MS = 3_000;
export const LOOK_YIELD_RECHECK_MS = 5_000;

export function createLookTurns() {
  let inRow = 0;
  let spentMs = 0;
  let freeSince: number | null = null;
  let phase: "idle" | "starting" | "looking" = "idle";
  const hasTurn = () => inRow < MAX_LOOKS_IN_ROW && spentMs < MAX_LOOK_STREAK_MS;
  return {
    /** Whether a due read may still go ahead of ordinary runs. */
    hasTurn,
    /** One browser read at a time. False = another has it. */
    tryBegin(): boolean {
      if (phase !== "idle") return false;
      phase = "starting";
      return true;
    },
    /** The read now holds a runner. */
    claimed(): void {
      phase = "looking";
      freeSince = null;
    },
    /** `counted`: it used a runner while ordinary runs were waiting. */
    end(counted: boolean, ms: number): void {
      phase = "idle";
      if (!counted) return;
      inRow += 1;
      spentMs += ms;
    },
    /** Asked with a runner free: whether an ordinary run should leave it to a read. */
    runShouldWait(due: boolean, now: Date): boolean {
      if (!due || phase === "looking" || !hasTurn()) {
        freeSince = null;
        return false;
      }
      freeSince ??= now.getTime();
      return now.getTime() - freeSince < LOOK_HOLD_MS;
    },
    /** No runner is free: the hold starts over when one is. */
    full(): void {
      freeSince = null;
    },
    runClaimed(): void {
      inRow = 0;
      spentMs = 0;
      freeSince = null;
    },
  };
}

export type LookTurns = ReturnType<typeof createLookTurns>;
