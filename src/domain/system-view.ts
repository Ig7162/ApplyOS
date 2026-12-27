/**
 * What /system shows, in order: one verdict, what is broken, then the rest. Pure: the page gathers the facts.
 * Commands, raw check text and build ids stay in `technical`, which the page keeps folded away.
 */
export type CheckState = "ok" | "bad" | "unknown";

export interface SystemCheck<Fix extends string = string> {
  /** A compose service name, or a check's own id. */
  id: string;
  state: CheckState;
  summary: string;
  technical?: string;
  fix?: Fix;
}

const NAMES: Readonly<Record<string, string>> = {
  postgres: "Database",
  redis: "Job queue",
  worker: "Form filling",
  gateway: "Live view",
  "egress-proxy": "Internet access for runs",
  "docker-proxy": "Docker access",
  "ops-docker-proxy": "Docker access for self-repair",
  ops: "Self-repair",
  fixtures: "Practice job site",
};

export const checkName = (id: string): string => NAMES[id] ?? id;

/** Checks that look at the same thing from two sides, shown once. */
const SAME_THING: Readonly<Record<string, string>> = { "worker-heartbeat": "worker", "job-site": "egress-proxy" };

const RANK: Readonly<Record<CheckState, number>> = { bad: 0, unknown: 1, ok: 2 };

/** One row per thing, holding the worse of its checks (and both technical lines). */
export function mergeChecks<Fix extends string>(checks: readonly SystemCheck<Fix>[]): SystemCheck<Fix>[] {
  const rows = new Map<string, SystemCheck<Fix>>();
  for (const check of checks) {
    const id = SAME_THING[check.id] ?? check.id;
    const seen = rows.get(id);
    if (!seen) {
      rows.set(id, { ...check, id });
      continue;
    }
    const worse = RANK[check.state] < RANK[seen.state] ? check : seen;
    const technical = [seen.technical, check.technical].filter(Boolean).join(" · ");
    rows.set(id, { ...worse, id, ...(technical ? { technical } : {}) });
  }
  return [...rows.values()];
}

export function verdict(checks: readonly SystemCheck[]): string {
  const bad = checks.filter((c) => c.state === "bad").length;
  if (bad === 0) return "Everything that was checked is working";
  return bad === 1 ? "1 thing needs attention" : `${bad} things need attention`;
}

export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 48 * 3600) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86_400)} days ago`;
}
