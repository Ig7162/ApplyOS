/** Pure decisions of the auto-updater. */

export const UPDATE_BRANCH = "claude/updates";
export const MAX_WAIT_FOR_RUNS_MS = 30 * 60_000;

export interface PullFacts {
  enabled: boolean;
  branch: string | null;
  dirty: boolean;
  localSha: string;
  remoteSha: string;
  isFastForward: boolean;
  /** Applications in RUNNING (AWAITING_HUMAN does not count). */
  running: number;
  /** When this update first had to wait for running applications. */
  waitingSince: number | null;
  now: number;
  /** A commit that was rolled back: not tried again until the branch moves past it. */
  badSha: string | null;
}

export type PullDecision = { kind: "none" | "skip" | "wait" | "pull"; reason: string };

export function decidePull(f: PullFacts): PullDecision {
  if (!f.enabled) return { kind: "none", reason: "off" };
  if (f.branch !== UPDATE_BRANCH) return { kind: "skip", reason: `skipped: not on ${UPDATE_BRANCH}` };
  if (f.dirty) return { kind: "skip", reason: "skipped: local changes" };
  if (f.localSha === f.remoteSha) return { kind: "none", reason: "up to date" };
  if (f.remoteSha === f.badSha) return { kind: "none", reason: "newest commit was rolled back; waiting for a new one" };
  if (!f.isFastForward) return { kind: "skip", reason: "skipped: not a fast-forward" };
  if (f.running > 0) {
    if (f.waitingSince !== null && f.now - f.waitingSince >= MAX_WAIT_FOR_RUNS_MS) {
      return { kind: "skip", reason: "skipped: applications still running after 30 min" };
    }
    return { kind: "wait", reason: "waiting for running applications" };
  }
  return { kind: "pull", reason: "new commits" };
}

export interface FollowUps {
  /** Dependencies changed: install, and restart the services so they install too. */
  install: boolean;
  migrate: boolean;
  websiteRestart: boolean;
  /** Changes ops has no permission to apply (it cannot create containers or build images). */
  manual: string[];
}

export function planFollowUps(files: readonly string[]): FollowUps {
  const any = (re: RegExp) => files.some((f) => re.test(f));
  const install = any(/^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/);
  const manual: string[] = [];
  if (any(/^docker-compose\.yml$/) || any(/^docker\/(egress-proxy|ops|fixtures)\//)) manual.push("run: pnpm runtime:up");
  if (any(/^docker\/browser-runner\//)) manual.push("run: pnpm runner:build");
  if (any(/^src\/ops\/supervisor\.ts$/)) manual.push("run: docker compose --profile runtime restart worker gateway ops");
  return {
    install,
    migrate: any(/^drizzle\//),
    websiteRestart: install || any(/^(src\/(app|components)\/|src\/proxy\.ts$|next\.config\.)/),
    manual,
  };
}

/** Roll back only what the update itself broke: a stack that was already unhealthy keeps the (possibly fixing) update. */
export function judgeUpdate(healthyBefore: boolean, healthyAfter: boolean): "keep" | "rollback" {
  return healthyBefore && !healthyAfter ? "rollback" : "keep";
}
