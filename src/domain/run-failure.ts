import type { FailureCode } from "./application-transition";
import { isTransientNavError } from "./network-errors";

export interface RunFailureClass {
  /** The code to record (a transient browser network error is recorded as NETWORK_ERROR, not AUTOMATION_ERROR). */
  code: FailureCode;
  /** A later attempt may succeed without any change by the user. Never true for anything that could have submitted. */
  transient: boolean;
}

/** Pure: decides whether a failed run should be retried automatically. Permanent failures (bad page, validation) fail at once. */
export function classifyRunFailure(code: FailureCode, message: string): RunFailureClass {
  if (code === "SUBMIT_UNKNOWN") return { code, transient: false };
  if (code === "NETWORK_ERROR" || code === "CONTAINER_START_FAILED") return { code, transient: true };
  if (code === "AUTOMATION_ERROR" && isTransientNavError(message)) return { code: "NETWORK_ERROR", transient: true };
  return { code, transient: false };
}

/** User-facing text for a network failure that ran out of tries. */
export function networkFailureMessage(tries: number): string {
  return `Couldn't reach the job site through the egress proxy after ${tries} ${tries === 1 ? "try" : "tries"}. Check your internet connection, then retry (run "pnpm doctor" to diagnose).`;
}
