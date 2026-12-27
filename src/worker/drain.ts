/**
 * The worker's drain (SIGTERM, or a request from ops): no new runs, waiting ones parked, running ones given a grace,
 * all of it bounded. What happens to each run is decided in domain/drain-plan.ts and done by the run processor.
 */
import { closeWithin } from "./shutdown";

export interface DrainSummary {
  parked: number;
  requeued: number;
  /** Runs that reached their own end during the drain. */
  finished: number;
  /** Runs stopped because the drain ran out of time. */
  ended: number;
  ms: number;
}

export interface DrainableRun {
  /** Called every second once the running grace is over. Must be safe to repeat. */
  expire(): Promise<void>;
  /** The drain is out of time. */
  end(): void;
}

export interface JoinedRun {
  /** Call once, when the run is completely over (torn down, and queued again if it is going to be). */
  leave(outcome: "parked" | "requeued" | "done"): void;
}

export interface DrainOptions {
  graceMs: number;
  maxMs: number;
  /** Stops the run queue handing out jobs, without waiting for the active ones. */
  pause(): Promise<unknown>;
  /** Once, after the runs are over. `parkedByUser` holds counts only. */
  report(summary: DrainSummary, parkedByUser: ReadonlyMap<string, number>): Promise<void>;
  onError?(step: "pause" | "report" | "expire", error: unknown): void;
}

export type DrainController = ReturnType<typeof createDrain>;

/** Kept back from the end of the drain for stopped runs to remove their containers. */
const TEARDOWN_RESERVE_MS = 15_000;
const EXPIRE_EVERY_MS = 1000;
const REPORT_CAP_MS = 5000;

export function createDrain(o: DrainOptions) {
  let started: Promise<DrainSummary> | null = null;
  let timedOut = false;
  const tracked = new Set<Promise<unknown>>();
  const runs = new Map<DrainableRun, { userId: string; expiring: boolean; ended: boolean }>();
  const parkedByUser = new Map<string, number>();
  const counts = { parked: 0, requeued: 0, finished: 0, ended: 0 };
  let graceOver = false;

  const expireAll = () => {
    for (const [run, state] of runs) {
      if (state.expiring || state.ended) continue;
      state.expiring = true;
      void run.expire()
        .catch((e: unknown) => o.onError?.("expire", e))
        .finally(() => { state.expiring = false; });
    }
  };
  const endAll = () => {
    timedOut = true;
    for (const [run, state] of runs) {
      state.ended = true;
      run.end();
    }
  };

  async function drainNow(): Promise<DrainSummary> {
    const startedAt = Date.now();
    await o.pause().catch((e: unknown) => o.onError?.("pause", e));
    const hardAt = o.maxMs - Math.min(TEARDOWN_RESERVE_MS, o.maxMs / 4);
    let repeat: NodeJS.Timeout | undefined;
    const grace = setTimeout(() => {
      graceOver = true;
      expireAll();
      repeat = setInterval(expireAll, EXPIRE_EVERY_MS);
    }, Math.min(o.graceMs, hardAt));
    const hard = setTimeout(endAll, hardAt);
    let cap: NodeJS.Timeout | undefined;
    const capped = new Promise<void>((resolve) => { cap = setTimeout(resolve, o.maxMs); });
    const settled = (async () => {
      // Jobs fetched just before the pause may still be arriving.
      while (tracked.size > 0) await Promise.allSettled([...tracked]);
    })();
    await Promise.race([settled, capped]);
    clearTimeout(grace);
    clearTimeout(hard);
    clearTimeout(cap);
    clearInterval(repeat);
    const summary = { ...counts, ms: Date.now() - startedAt };
    await closeWithin([o.report(summary, parkedByUser).catch((e: unknown) => o.onError?.("report", e))], REPORT_CAP_MS);
    return summary;
  }

  return {
    draining: () => started !== null,
    graceExpired: () => graceOver,
    /** Every run job goes through this, so the drain can wait for it. */
    track<T>(job: Promise<T>): Promise<T> {
      tracked.add(job);
      const done = () => void tracked.delete(job);
      job.then(done, done);
      return job;
    },
    join(userId: string, run: DrainableRun): JoinedRun {
      const state = { userId, expiring: false, ended: timedOut };
      runs.set(run, state);
      if (timedOut) run.end();
      return {
        leave(outcome) {
          if (!runs.delete(run) || started === null) return;
          if (outcome === "parked") {
            counts.parked += 1;
            parkedByUser.set(userId, (parkedByUser.get(userId) ?? 0) + 1);
          } else if (outcome === "requeued") counts.requeued += 1;
          else if (state.ended) counts.ended += 1;
          else counts.finished += 1;
        },
      };
    },
    /** Idempotent: a SIGTERM during a requested drain waits for the same one. */
    drain(): Promise<DrainSummary> {
      started ??= drainNow();
      return started;
    },
  };
}
