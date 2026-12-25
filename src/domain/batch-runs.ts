/**
 * Batch runs: similar applications run back to back, and the first of a group is a test for the rest. Pure.
 * Nothing here submits or starts a run; it only nudges the order and can hold a group back for a while.
 */
import { detectAts } from "./job-url";

/** A group this large gets a test run first. */
export const CANARY_GROUP_MIN = 3;
/** A held group is let go by itself after this long, so nothing is stuck for ever. */
export const HOLD_MS = 6 * 60 * 60_000;
/** A test run that has said nothing for this long no longer holds the others back. */
export const TESTING_STALE_MS = 20 * 60_000;
/** A passed group is not tested again within this time. */
export const PASSED_MS = HOLD_MS;
/** Fields that would not take their answer: this many in one run says the filler has a problem with the site. */
export const NOT_STUCK_MANY = 3;

/** The job system a link belongs to, else the site itself. */
export function hostFamily(url: string): string {
  if (!URL.canParse(url)) return "other";
  const u = new URL(url);
  return detectAts(u) ?? u.hostname.toLowerCase().replace(/^www\./, "");
}

export type CanaryState = "TESTING" | "PASSED" | "HELD" | "OPEN";

export interface CanaryRow {
  state: CanaryState;
  applicationId: string | null;
  heldUntil: Date | null;
  updatedAt: Date;
}

export type CanaryDecision =
  /** Run as usual. */
  | "go"
  /** Run, and be the test for the group. */
  | "test"
  /** A test is running: look again shortly. */
  | "wait"
  /** The group is held after a bad test. */
  | "held";

export function canaryDecision(input: {
  row: CanaryRow | null;
  applicationId: string;
  /** The test application is running right now. */
  testRunning: boolean;
  /** Queued applications of this family, this one included. */
  groupSize: number;
  now: Date;
}): CanaryDecision {
  const { row, now } = input;
  const age = row ? now.getTime() - row.updatedAt.getTime() : 0;
  // The user asked for one more test: the next run is it, however few are left.
  if (row?.state === "TESTING" && row.applicationId === null) return "test";
  if (row?.state === "HELD" && row.heldUntil && row.heldUntil.getTime() > now.getTime()) return "held";
  if (row?.state === "TESTING" && row.applicationId !== input.applicationId && input.testRunning && age < TESTING_STALE_MS) return "wait";
  if (row?.state === "PASSED" && age < PASSED_MS) return "go";
  // A hold that ran out is not followed by another test straight away: the group simply runs.
  if (row?.state === "HELD") return "go";
  return input.groupSize >= CANARY_GROUP_MIN ? "test" : "go";
}

/** How a test run ended, as far as the filler is concerned. */
export type CanaryResult = "passed" | "failed" | "unknown";

export function canaryResultAtHandoff(input: { code?: string | undefined; failedFields: number }): CanaryResult {
  if (input.code === "NO_FORM" || input.code === "STUCK_FIRST_PAGE" || input.code === "SITE_BLOCKED") return "failed";
  // Needing the user's answer is normal.
  return input.failedFields >= NOT_STUCK_MANY ? "failed" : "passed";
}

export function canaryResultAtEnd(input: { submitted: boolean; code?: string | undefined; reason?: string | undefined }): CanaryResult {
  if (input.submitted || input.code === "PREPARED") return "passed";
  if (input.code === "AUTOMATION_ERROR" && /form (was )?not found|form not found|couldn t find|couldn't find|no recognizable fields|could not reach/i.test(input.reason ?? "")) return "failed";
  // Network trouble, a cancel or a lost runner says nothing about the form filler.
  return "unknown";
}

/**
 * A job waiting for a free runner looks again a little sooner when it is like the run before it, so similar ones tend to
 * go back to back. At most one urgency step (domain/closing-soon.ts waits 2 s per step), so it never overrides more.
 */
export const BATCH_BONUS_MAX_MS = 2000;

export function batchBonusMs(input: { sameFamily: boolean; overlap: number }): number {
  if (!input.sameFamily) return 0;
  return Math.round(BATCH_BONUS_MAX_MS * (0.75 + 0.25 * Math.max(0, Math.min(1, input.overlap))));
}

/** Share of questions two forms have in common (0..1). */
export function questionOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const q of a) if (b.has(q)) shared += 1;
  return shared / (a.size + b.size - shared);
}

export interface BatchItem {
  id: string;
  family: string;
  /** Run priority (domain/fast-lane.ts): lower is sooner. */
  priority: number;
  questions: ReadonlySet<string>;
}

/**
 * The order to queue several applications released together: by priority, and within one priority step similar ones next
 * to each other (same system first, then the most shared questions).
 */
export function orderBySimilarity<T extends BatchItem>(items: readonly T[]): T[] {
  const left = [...items].sort((a, b) => a.priority - b.priority);
  const out: T[] = [];
  while (left.length > 0) {
    const previous = out[out.length - 1];
    const best = left[0]!.priority;
    let pick = 0;
    if (previous) {
      let score = -1;
      for (const [i, item] of left.entries()) {
        // Never ahead of something more than one step more urgent, and never ahead of the fast lane.
        if (item.priority > best + 1 || (best === 1 && item.priority !== 1)) continue;
        const s = (item.family === previous.family ? 2 : 0) + questionOverlap(item.questions, previous.questions);
        if (s > score) {
          score = s;
          pick = i;
        }
      }
    }
    out.push(...left.splice(pick, 1));
  }
  return out;
}
