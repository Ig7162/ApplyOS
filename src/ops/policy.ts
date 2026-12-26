/** Pure rules for when the ops service may restart something. */

/** Compose services ops may ever restart. Runner containers are not compose services, so they can never match. */
export const HEALABLE_SERVICES = ["postgres", "redis", "docker-proxy", "egress-proxy", "worker", "gateway", "mailpit", "fixtures"] as const;
export type HealableService = (typeof HEALABLE_SERVICES)[number];

export const UNHEALTHY_CHECKS = 2;
export const MAX_RESTARTS = 3;
export const RESTART_WINDOW_MS = 15 * 60_000;
export const EGRESS_RESTART_EVERY_MS = 10 * 60_000;
export const MANUAL_RESTART_EVERY_MS = 30_000;
/** A worker that started more recently than this is still installing or booting. */
export const WORKER_BOOT_GRACE_MS = 3 * 60_000;
export const STUCK_RUN_MS = 5 * 60_000;

export type RestartDecision = "restart" | "wait" | "degraded" | "newly_degraded";

/** At most MAX_RESTARTS per service per window; after that the service is left alone until it is healthy again. */
export class RestartBudget {
  private readonly history = new Map<string, number[]>();
  private readonly latched = new Set<string>();

  take(service: string, now: number, minGapMs = 0, max = MAX_RESTARTS): RestartDecision {
    if (this.latched.has(service)) return "degraded";
    const recent = (this.history.get(service) ?? []).filter((t) => now - t < Math.max(RESTART_WINDOW_MS, minGapMs));
    const last = recent.at(-1);
    if (last !== undefined && now - last < minGapMs) return "wait";
    if (recent.filter((t) => now - t < RESTART_WINDOW_MS).length >= max) {
      this.latched.add(service);
      return "newly_degraded";
    }
    this.history.set(service, [...recent, now]);
    return "restart";
  }

  isDegraded(service: string): boolean {
    return this.latched.has(service);
  }

  /** Healthy again: it may be restarted again later, but the history keeps counting against the window. */
  recovered(service: string): void {
    this.latched.delete(service);
  }
}
