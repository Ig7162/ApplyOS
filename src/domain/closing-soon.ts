/**
 * "Closing-soon priority": a guess at how close a job posting is to closing, from how long it has been open and how long
 * postings from the same source usually stayed open. An estimate, never a fact. Pure.
 */
import { freshnessOf, type PostingTimes } from "./freshness";

const DAY_MS = 24 * 60 * 60_000;

/** A median from fewer closed postings than this is not believed. */
export const MIN_SAMPLES = 5;
export const DEFAULT_LIFETIME_DAYS = 30;
/** "Closing soon": this many days or fewer of the usual lifetime are left. */
export const CLOSING_SOON_DAYS = 3;
/** Open this many times longer than usual: it is not following the pattern (an evergreen listing), so no "soon" tag. */
const OUTLIVED_FACTOR = 2;
const OUTLIVED_URGENCY = 50;
/** A posting closed this long before a run that never started fails the run. */
export const CLOSED_GRACE_MS = DAY_MS;

export interface LifetimeStats {
  readonly samples: number;
  readonly medianDays: number;
}

export interface LifetimeHistory {
  readonly bySource: ReadonlyMap<string, LifetimeStats>;
  readonly global: LifetimeStats | null;
}

/** One stored copy of a posting (the same job can be on a company board and on the SimplifyJobs list). */
export interface UrgencyPosting extends PostingTimes {
  readonly sourceId: string;
  readonly simplifyListedAt: Date | null;
  readonly closedAt: Date | null;
}

export interface ClosingEstimate {
  /** 0-100. */
  readonly urgency: number;
  readonly label: "Closing soon" | "Posting closed" | `Open ~${number} days`;
  readonly reason: string;
  /** Set only when no copy is still open: when the last one closed. */
  readonly closedAt: Date | null;
}

interface Typical {
  readonly days: number;
  readonly basis: "source" | "global" | "default";
}

const enough = (s: LifetimeStats | null | undefined): s is LifetimeStats => !!s && s.samples >= MIN_SAMPLES && s.medianDays > 0;

export function typicalLifetime(sourceIds: readonly string[], history: LifetimeHistory): Typical {
  const own = sourceIds.map((id) => history.bySource.get(id)).find(enough);
  if (own) return { days: own.medianDays, basis: "source" };
  if (enough(history.global)) return { days: history.global.medianDays, basis: "global" };
  return { days: DEFAULT_LIFETIME_DAYS, basis: "default" };
}

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

function reasonFor(t: Typical, open: number): string {
  const n = days(Math.max(1, Math.round(t.days)));
  const usual =
    t.basis === "source" ? `This company usually closes roles in ~${n}`
    : t.basis === "global" ? `Roles usually close in ~${n}`
    : `No closing history yet (assuming ~${n})`;
  return `${usual}; open ${days(open)}`;
}

/** Null when no posting is known: neutral. */
export function estimateClosing(postings: readonly UrgencyPosting[], history: LifetimeHistory, now: Date): ClosingEstimate | null {
  if (postings.length === 0) return null;
  const open = postings.filter((p) => p.closedAt === null);
  if (open.length === 0) {
    const closedAt = new Date(Math.max(...postings.map((p) => p.closedAt?.getTime() ?? 0)));
    return { urgency: 0, label: "Posting closed", reason: "The job board no longer lists this posting", closedAt };
  }
  const since = Math.min(...open.map((p) => Math.min(freshnessOf(p, now).at.getTime(), p.simplifyListedAt?.getTime() ?? Infinity)));
  const age = Math.max(0, (now.getTime() - since) / DAY_MS);
  const typical = typicalLifetime(open.map((p) => p.sourceId), history);
  const openDays = Math.floor(age);
  const outlived = age > typical.days * OUTLIVED_FACTOR;
  const soon = !outlived && typical.days - age <= CLOSING_SOON_DAYS;
  const urgency = outlived ? OUTLIVED_URGENCY : Math.round(100 * Math.min(1, age / typical.days));
  return { urgency, label: soon ? "Closing soon" : `Open ~${openDays} days`, reason: reasonFor(typical, openDays), closedAt: null };
}

/** An application with no known posting sits in the middle: ahead of a brand new role, behind an old one. */
const NEUTRAL_PRIORITY = 6;

/**
 * BullMQ priority of a normal run, 2 (most urgent) to 10. Lower = sooner; 1 is the fast lane's. A company that moves
 * fast (domain/fast-loop.ts) goes one step sooner, never past 2.
 */
export function urgencyPriority(urgency: number | null, movesFast = false): number {
  const base = urgency === null ? NEUTRAL_PRIORITY : 10 - Math.round((Math.min(100, Math.max(0, urgency)) / 100) * 8);
  return movesFast ? Math.max(2, base - 1) : base;
}

/** Only a run that never started and that nobody is waiting on or asked for again. */
export function failsAsClosed(
  run: { startedAt: Date | null; attemptCount: number; fastLane: boolean },
  estimate: ClosingEstimate | null,
  now: Date,
): boolean {
  // attemptCount > 0 means the user retried it: their call, even with the posting closed.
  if (run.startedAt !== null || run.attemptCount > 0 || run.fastLane) return false;
  return !!estimate?.closedAt && now.getTime() - estimate.closedAt.getTime() >= CLOSED_GRACE_MS;
}
