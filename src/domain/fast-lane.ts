/**
 * "Do it now": a pasted link the user is waiting on goes before other queued work. Pure ordering rules. Nothing here
 * ever stops a run that has started.
 */

/** BullMQ serves a job with NO priority before any prioritized one, so normal runs need a number too. Lower = sooner. */
export const FAST_LANE_PRIORITY = 1;
export const NORMAL_RUN_PRIORITY = 10;
export const runPriority = (fastLane: boolean): number => (fastLane ? FAST_LANE_PRIORITY : NORMAL_RUN_PRIORITY);

/** A fast-lane job with no free runner looks again sooner than the others (which wait 15 s). */
export const FAST_LANE_RECHECK_MS = 3_000;
/** Longer than this in the queue and it no longer holds others back, so one stuck job cannot starve the rest. */
export const FAST_LANE_HOLD_MS = 10 * 60_000;

export interface QueuedRun {
  id: string;
  fastLane: boolean;
  /** Held for the overnight window. */
  overnightHold: boolean;
  queuedAt: Date;
}

/**
 * Whether this run should leave the next free runner to someone else. BullMQ priority alone cannot do it: jobs waiting
 * for capacity sit in "delayed" and whichever wakes first would take the slot.
 */
export function yieldsToFastLane(self: { id: string; fastLane: boolean }, queued: readonly QueuedRun[], now: Date): boolean {
  if (self.fastLane) return false;
  return queued.some((q) => q.id !== self.id && q.fastLane && !q.overnightHold && now.getTime() - q.queuedAt.getTime() < FAST_LANE_HOLD_MS);
}
