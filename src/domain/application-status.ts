import type { ApplicationStatus } from "@/db/schema";

/**
 * The ONLY place application status transitions are defined.
 * Persisting a transition is a compare-and-swap:
 *   UPDATE applications SET status = $to ... WHERE id = $id AND status = $from RETURNING *
 * Zero rows returned means the transition was illegal or lost a race; throw.
 * The same transaction must insert an application_events row.
 */
export const ALLOWED_TRANSITIONS: Readonly<Record<ApplicationStatus, readonly ApplicationStatus[]>> = {
  QUEUED: ["RUNNING", "FAILED"], // FAILED = cancelled before start
  RUNNING: ["AWAITING_HUMAN", "SUBMITTED", "FAILED"],
  AWAITING_HUMAN: ["RUNNING", "SUBMITTED", "FAILED"], // FAILED = timeout / abandoned
  FAILED: ["QUEUED"], // retry: increment attempt_count
  SUBMITTED: [],
};

/** Statuses during which a runner container and live-view session may exist. */
export const LIVE_STATUSES = ["RUNNING", "AWAITING_HUMAN"] as const satisfies readonly ApplicationStatus[];

export function canTransition(from: ApplicationStatus, to: ApplicationStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: ApplicationStatus, to: ApplicationStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`Illegal application status transition: ${from} -> ${to}`);
  }
}

export function isLive(status: ApplicationStatus): boolean {
  return (LIVE_STATUSES as readonly ApplicationStatus[]).includes(status);
}
