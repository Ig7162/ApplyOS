export const START_PHASES = ["create", "start", "ip", "health", "cdp"] as const;
export type StartPhase = (typeof START_PHASES)[number];

export interface StartTiming {
  createMs: number;
  startMs: number;
  ipMs: number;
  healthMs: number;
  cdpMs: number;
  totalMs: number;
}

export interface StartStopwatch {
  /** Ends `phase` now: its duration is the time since the previous mark (or since creation). */
  mark(phase: StartPhase): void;
  /** Phases not yet marked report 0. Safe to call at any point (e.g. on a failed start). */
  snapshot(): StartTiming;
}

/** Pure phase stopwatch for the runner start loop; `now` is injectable for tests. Holds no secrets, only durations. */
export function createStartStopwatch(now: () => number = Date.now): StartStopwatch {
  const t0 = now();
  let last = t0;
  const spent: Record<StartPhase, number> = { create: 0, start: 0, ip: 0, health: 0, cdp: 0 };
  return {
    mark(phase) {
      const t = now();
      spent[phase] += Math.max(0, t - last);
      last = t;
    },
    snapshot() {
      return {
        createMs: spent.create,
        startMs: spent.start,
        ipMs: spent.ip,
        healthMs: spent.health,
        cdpMs: spent.cdp,
        totalMs: Math.max(0, last - t0),
      };
    },
  };
}
