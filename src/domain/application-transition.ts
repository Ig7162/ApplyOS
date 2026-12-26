import type { ApplicationStatus } from "@/db/schema";
import { assertTransition, isLive } from "./application-status";

export const FAILURE_CODES = [
  "CANCELLED",
  "CONTAINER_START_FAILED",
  "RUN_TIMEOUT",
  "HUMAN_TIMEOUT",
  "WORKER_LOST",
  "WORKER_SHUTDOWN",
  "RUNNER_LOST",
  "AUTOMATION_ERROR",
  "NETWORK_ERROR",
  /** A run that pressed Submit ended without the submission being recorded. Never retried automatically. */
  "SUBMIT_UNKNOWN",
  /** Not a failure: the attempt was parked for the user (domain/prepared.ts). Shown as "Prepared". */
  "PREPARED",
  /** The posting closed a day or more before the run could start (domain/closing-soon.ts). */
  "POSTING_CLOSED",
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

export const PREPARED_MESSAGE = "Prepared — waiting for you";

export const SUBMIT_UNKNOWN_MESSAGE = "ApplyOS may have submitted this — check your email before retrying.";

export type HumanReason = "CAPTCHA" | "LOGIN_REQUIRED" | "FINAL_REVIEW" | "UNKNOWN_FIELD" | "WORKDAY_ACCOUNT";

export interface TransitionInput {
  now?: Date;
  reason?: HumanReason; // required for AWAITING_HUMAN
  failureCode?: FailureCode; // required for FAILED
  failureReason?: string; // required for FAILED
}

/** Column values to set. Null means "set to NULL". */
export interface TransitionPatch {
  set: Record<string, unknown>;
  /** startedAt should be set only if currently null. */
  startedAtIfNull: boolean;
  /** attempt_count should be incremented. */
  incrementAttempt: boolean;
}

/**
 * Pure: validates the edge and returns the column patch a transition implies.
 * The DB layer applies it with a compare-and-swap UPDATE.
 */
export function buildTransitionPatch(
  from: ApplicationStatus,
  to: ApplicationStatus,
  input: TransitionInput = {},
): TransitionPatch {
  assertTransition(from, to);
  const now = input.now ?? new Date();
  const set: Record<string, unknown> = { status: to };
  let startedAtIfNull = false;
  let incrementAttempt = false;

  switch (to) {
    case "RUNNING":
      startedAtIfNull = true;
      set.humanActionReason = null;
      set.awaitingHumanSince = null;
      break;
    case "AWAITING_HUMAN":
      if (!input.reason) throw new Error("AWAITING_HUMAN requires a reason");
      set.humanActionReason = input.reason;
      set.awaitingHumanSince = now;
      break;
    case "SUBMITTED":
      set.submittedAt = now;
      set.humanActionReason = null;
      set.awaitingHumanSince = null;
      break;
    case "FAILED":
      if (!input.failureCode || !input.failureReason) throw new Error("FAILED requires failureCode and failureReason");
      set.failureCode = input.failureCode;
      set.failureReason = input.failureReason;
      set.failedAt = now;
      set.humanActionReason = null;
      set.awaitingHumanSince = null;
      break;
    case "QUEUED":
      // retry: FAILED -> QUEUED
      incrementAttempt = true;
      set.failureCode = null;
      set.failureReason = null;
      set.failedAt = null;
      set.queuedAt = now;
      break;
  }

  // Leaving a live status for a terminal/non-live one tears down runner state.
  if (isLive(from) && !isLive(to)) {
    set.containerId = null;
    set.runnerHost = null;
    set.vncWsPort = null;
    set.vncTokenHash = null;
    set.vncTokenScope = null;
    set.vncTokenExpiresAt = null;
  }

  return { set, startedAtIfNull, incrementAttempt };
}
