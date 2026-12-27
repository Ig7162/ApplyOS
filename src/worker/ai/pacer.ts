import { PACE_WINDOW_MS, paceDelayMs, type PaceEntry, type PaceLimits } from "@/domain/ai-pacing";

export interface Clock {
  now(): number;
  /** Rejects when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      signal?.throwIfAborted();
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason instanceof Error ? signal.reason : new Error("aborted"));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
};

/** One per provider, shared by every run in this worker process. */
export class Pacer {
  private history: PaceEntry[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly limits: PaceLimits,
    private readonly clock: Clock,
  ) {}

  /** How long `acquire` would sleep now, not counting callers already queued. */
  delayFor(tokens: number): number {
    return Math.max(0, paceDelayMs(this.history, this.clock.now(), tokens, this.limits));
  }

  acquire(tokens: number, signal: AbortSignal): Promise<void> {
    const turn = this.queue.then(async () => {
      for (;;) {
        signal.throwIfAborted();
        const wait = paceDelayMs(this.history, this.clock.now(), tokens, this.limits);
        if (wait <= 0) break;
        await this.clock.sleep(wait, signal);
      }
      const now = this.clock.now();
      this.history = [...this.history.filter((e) => now - e.atMs < PACE_WINDOW_MS), { atMs: now, tokens }];
    });
    // The next caller queues behind this one whether or not it succeeds; the failure still reaches `turn`'s caller.
    this.queue = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  }
}
