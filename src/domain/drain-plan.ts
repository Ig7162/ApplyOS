/**
 * "Updates never kill runs": what a restarting worker does with each live run. Pure, and dependency-free because the
 * supervisor and ops read the time limits from here too.
 */
export const DRAIN_RUNNING_GRACE_MS = 120_000;
export const DRAIN_MAX_MS = 180_000;
/** How much longer than the drain itself the supervisor and updater wait before giving up on it. */
export const DRAIN_ACK_SLACK_MS = 10_000;
/** Shown with the prepared application. */
export const PAUSED_FOR_UPDATE_NOTE = "Paused for an update. Open it when you're ready";

/** A time limit from the environment; anything unusable is the default. */
export function drainMs(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw && Number.isInteger(n) && n > 0 ? n : fallback;
}

export interface DrainRun {
  state: "RUNNING" | "AWAITING_HUMAN";
  /** Submit was pressed, or may have been (a submissions row exists). */
  pressedSubmit: boolean;
  /** The user has had this form (answered a handoff, now or before it was reopened). */
  humanInvolved: boolean;
  /** What was typed and filled can be replayed (the encryption key is there). */
  canReplay: boolean;
  /** This run was already re-queued for a restart once. */
  restartRequeued: boolean;
  graceExpired: boolean;
  /** The whole drain is out of time. */
  maxExpired: boolean;
}

/**
 * CONTINUE: leave it going. PARK: save it as a prepared application (if parking fails, a RUNNING run past its grace is
 * ENDed and a waiting one carries on). REQUEUE: end it and queue it again. END: stop it as a shutdown always did, where
 * the usual rules apply (SUBMIT_UNKNOWN once Submit was pressed).
 */
export type DrainAction = "CONTINUE" | "PARK" | "REQUEUE" | "END";

export function decideDrain(run: DrainRun): DrainAction {
  if (run.maxExpired) return "END";
  // A press in flight is left to be confirmed: never parked, never queued again.
  if (run.pressedSubmit) return "CONTINUE";
  if (run.state === "AWAITING_HUMAN") return "PARK";
  if (!run.graceExpired) return "CONTINUE";
  // Queued again it carries on by itself; without its answers a form the user had a say in is parked instead.
  return run.restartRequeued || (run.humanInvolved && !run.canReplay) ? "PARK" : "REQUEUE";
}
