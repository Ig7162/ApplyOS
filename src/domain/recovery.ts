/**
 * "Never lose": what happens to a run that was lost (crash, dead runner or worker, automation error) before any Submit
 * press. Pure. It starts again from its checkpoint in a fresh browser at most twice per chain, spaced, then it is kept
 * as PREPARED. With Submit on record none of this applies: SUBMIT_UNKNOWN rules do.
 */
import type { FailureCode } from "./application-transition";

export const RECOVERY_DELAYS_MS = [15_000, 120_000] as const;
export const MAX_RECOVERIES = RECOVERY_DELAYS_MS.length;

/** Ways a run is lost. Network and runner-start failures keep their own retries (run-failure.ts). */
export const RECOVERABLE: ReadonlySet<FailureCode> = new Set<FailureCode>([
  "AUTOMATION_ERROR", "RUN_TIMEOUT", "RUNNER_LOST", "WORKER_LOST", "WORKER_SHUTDOWN", "NETWORK_ERROR",
]);

/** Also how the morning summary finds the runs that crashed (db/overnight.ts). */
export const RECOVERY_NOTE_START = "The browser was lost; starting again";
export const recoveryNote = (n: number): string => `${RECOVERY_NOTE_START} from the saved place (${n} of ${MAX_RECOVERIES})`;
export const KEPT_NOTE = "ApplyOS hit a problem, so your form was saved";
export const MAYBE_PRESSED_NOTE = "You may already have pressed Submit on the site — check your email before finishing this one";
