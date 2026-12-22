/** Pulls fixes from the update branch while nobody is at the computer, and undoes them if they break the stack. */
import type { Logger } from "pino";
import type { UpdateStatus } from "@/lib/ops-protocol";
import type { Git } from "./git";
import { decidePull, judgeUpdate, planFollowUps, UPDATE_BRANCH, type FollowUps } from "./update-plan";

export const HEALTH_WINDOW_MS = 2 * 60_000;
export const HEALTH_POLL_MS = 10_000;
/** Healthy this many polls in a row, so a process that starts and then crashes does not pass. */
const HEALTHY_STREAK = 3;

export interface UpdaterDeps {
  git: Git;
  enabled(): Promise<boolean>;
  runningApplications(): Promise<number>;
  /** Stops and restarts new runs being picked up, so none starts in the middle of an update. */
  pauseRuns(): Promise<void>;
  resumeRuns(): Promise<void>;
  /** While held, the supervisors do not reload. "ops" holds only the ops process itself. */
  hold(scope: "all" | "ops"): Promise<void>;
  release(scope: "all" | "ops"): Promise<void>;
  writeBuildId(id: string): Promise<void>;
  install(): Promise<void>;
  migrate(): Promise<void>;
  /** Restarting a service makes it run `pnpm install` for its own node_modules. */
  restartServices(): Promise<void>;
  restartSelf(): Promise<void>;
  /** Worker heartbeat fresh (with this build, when given) and the gateway answering /healthz. */
  healthy(build: string | null): Promise<boolean>;
  badCommit(): Promise<string | null>;
  markBadCommit(sha: string): Promise<void>;
  status(): Promise<UpdateStatus | null>;
  saveStatus(status: UpdateStatus): Promise<void>;
  record(event: { check: string; action: string; result: string }): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
  log: Logger;
}

const short = (sha: string) => sha.slice(0, 7);
const buildId = (sha: string) => `git-${short(sha)}`;
const errName = (e: unknown) => (e instanceof Error ? e.name : "unknown");

export function createUpdater(d: UpdaterDeps) {
  let waitingSince: number | null = null;
  let busy = false;

  async function event(action: string, result: string) {
    d.log.info({ action, result }, "ops.update");
    await d.record({ check: "auto-update", action, result }).catch((e: unknown) => d.log.warn({ errName: errName(e) }, "ops.event_not_saved"));
  }

  /** Saves what /system shows; an event is written only when the result changes, not every five minutes. */
  async function report(patch: Partial<UpdateStatus> & { lastResult: string; enabled: boolean }) {
    const prev = await d.status();
    await d.saveStatus({
      commit: null, websiteRestartSince: null, manual: null, ...prev, ...patch, lastCheckAt: d.now(),
    });
    if (prev?.lastResult !== patch.lastResult && patch.enabled) await event("check", patch.lastResult);
  }

  async function waitHealthy(build: string): Promise<boolean> {
    const deadline = d.now() + HEALTH_WINDOW_MS;
    let streak = 0;
    while (d.now() < deadline) {
      await d.sleep(HEALTH_POLL_MS);
      streak = (await d.healthy(build)) ? streak + 1 : 0;
      if (streak >= HEALTHY_STREAK) return true;
    }
    return false;
  }

  /** Moves the checkout (forward or back) and gets the running services onto it. */
  async function switchTo(sha: string, plan: FollowUps, move: () => Promise<void>) {
    await d.hold("all");
    try {
      await move();
      await d.writeBuildId(buildId(sha));
      if (plan.install) await d.install();
    } finally {
      await d.release("all"); // the supervisors now see the new files
    }
    if (plan.install) await d.restartServices();
  }

  async function apply(from: string, to: string) {
    const plan = planFollowUps(await d.git.changedFiles(from, to));
    const healthyBefore = await d.healthy(null);
    await d.hold("ops");
    let selfRestart = false;
    try {
      await event("pull", `${short(from)} -> ${short(to)}`);
      let applied = true;
      try {
        await switchTo(to, plan, () => d.git.fastForward(to));
        if (plan.migrate) {
          await d.migrate();
          await event("migrate", "ok");
        }
      } catch (e) {
        applied = false;
        await event("apply", `failed (${errName(e)})`);
      }
      const healthy = applied && (await waitHealthy(buildId(to)));

      if (applied && judgeUpdate(healthyBefore, healthy) === "keep") {
        selfRestart = plan.install;
        const result = healthy ? `updated to ${short(to)}` : `updated to ${short(to)} (stack was already unhealthy and still is)`;
        await report({
          enabled: true, lastResult: result, commit: to, manual: plan.manual.join("; ") || null,
          ...(plan.websiteRestart ? { websiteRestartSince: d.now() } : {}),
        });
        if (plan.manual.length > 0) await event("needs manual restart", plan.manual.join("; "));
        if (plan.websiteRestart) await event("website restart needed", short(to));
        return;
      }

      await d.markBadCommit(to);
      // Never throw away anything that appeared since the pull.
      if ((await d.git.head()) !== to) {
        await report({ enabled: true, lastResult: applied ? "unhealthy; not rolled back: the checkout moved" : "update failed", commit: await d.git.head() });
        return;
      }
      if (await d.git.dirty()) {
        await report({ enabled: true, lastResult: "unhealthy; not rolled back: local changes appeared", commit: to });
        return;
      }
      await switchTo(from, plan, () => d.git.resetHard(from));
      const note = plan.migrate ? " (database migrations stay applied)" : "";
      await report({ enabled: true, lastResult: `rolled back ${short(to)} -> ${short(from)}${note}`, commit: from, manual: null });
    } finally {
      await d.release("ops");
    }
    if (selfRestart) await d.restartSelf();
  }

  async function check() {
    const enabled = await d.enabled();
    const local = await d.git.head();
    if (!enabled) {
      waitingSince = null;
      return report({ enabled, lastResult: "off", commit: local });
    }
    const branch = await d.git.branch();
    const dirty = branch === UPDATE_BRANCH && (await d.git.dirty());
    let remote = local;
    let fastForward = true;
    if (branch === UPDATE_BRANCH && !dirty) {
      try {
        remote = await d.git.fetch();
      } catch (e) {
        d.log.warn({ errName: errName(e) }, "ops.update_fetch_failed");
        return report({ enabled, lastResult: "fetch failed (network, or GIT_UPDATE_TOKEN for a private repo)", commit: local });
      }
      fastForward = remote === local || (await d.git.isAncestor(local, remote));
    }
    const facts = {
      enabled, branch, dirty, localSha: local, remoteSha: remote, isFastForward: fastForward,
      running: await d.runningApplications(), waitingSince, now: d.now(), badSha: await d.badCommit(),
    };
    let decision = decidePull(facts);
    if (decision.kind === "wait") waitingSince ??= d.now();
    else waitingSince = null;

    if (decision.kind === "pull") {
      await d.pauseRuns();
      try {
        // Looked again with the queue paused: a run may have been claimed in between.
        if ((await d.runningApplications()) === 0) return await apply(local, remote);
        decision = { kind: "wait", reason: "waiting for running applications" };
        waitingSince = d.now();
      } finally {
        await d.resumeRuns();
      }
    }
    return report({ enabled, lastResult: decision.reason, commit: local });
  }

  return {
    async tick() {
      if (busy) return;
      busy = true;
      try {
        await check();
      } catch (e) {
        await event("check", `failed (${errName(e)})`);
      } finally {
        busy = false;
      }
    },
    /** True while waiting for runs, so the caller can look again sooner. */
    isWaiting: () => waitingSince !== null,
  };
}
