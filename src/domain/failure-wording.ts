import type { FailureCode } from "./application-transition";

/** Plain words for a stored failure code. Pure, client safe. */
const WORDING: Readonly<Record<FailureCode, string>> = {
  CANCELLED: "Cancelled",
  CONTAINER_START_FAILED: "The browser couldn't start",
  RUN_TIMEOUT: "The run took too long",
  HUMAN_TIMEOUT: "Timed out waiting for you",
  WORKER_LOST: "The run stopped unexpectedly",
  WORKER_SHUTDOWN: "Stopped by a server restart",
  RUNNER_LOST: "The browser stopped unexpectedly",
  AUTOMATION_ERROR: "Automation hit an error",
  NETWORK_ERROR: "Couldn't reach the job site",
  SUBMIT_UNKNOWN: "May have been submitted",
  PREPARED: "Prepared — waiting for you",
  POSTING_CLOSED: "The job posting closed before it ran",
};

/** An unknown code is shown as it is. */
export const failureWording = (code: string): string => (Object.hasOwn(WORDING, code) ? WORDING[code as FailureCode] : code);
