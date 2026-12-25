import type { ApplicationStatus } from "@/db/schema";
import type { FailureCode } from "@/domain/application-transition";
import type { ManagedContainer } from "../docker/client";

export interface ReconcileApp {
  id: string;
  status: ApplicationStatus;
  attemptCount: number;
  containerId: string | null;
  awaitingHumanSince: Date | null;
  updatedAt: Date;
  /** A live worker is heartbeating this run. */
  hasHeartbeat: boolean;
  /** A BullMQ job exists for this application id. */
  hasJob: boolean;
}

export interface ReconcileConfig {
  humanWaitTimeoutMs: number;
  graceMs: number;
}

export type ReconcileAction =
  | { kind: "KILL_CONTAINER"; containerId: string; reason: string }
  | { kind: "FAIL_APP"; id: string; from: "RUNNING" | "AWAITING_HUMAN"; attempt: number; code: FailureCode; reason: string }
  | { kind: "REENQUEUE"; id: string; attempt: number };

const isLiveStatus = (s: ApplicationStatus): s is "RUNNING" | "AWAITING_HUMAN" => s === "RUNNING" || s === "AWAITING_HUMAN";

/** Pure decision function for the reaper. Scope: one Docker host (containers are pre-filtered by worker_host label). */
export function decideReconcile(
  containers: ManagedContainer[],
  apps: ReconcileApp[],
  now: Date,
  cfg: ReconcileConfig,
): ReconcileAction[] {
  const actions: ReconcileAction[] = [];
  const appById = new Map(apps.map((a) => [a.id, a]));
  const containerByApp = new Map<string, ManagedContainer>();
  for (const c of containers) if (c.appId) containerByApp.set(c.appId, c);
  const failed = new Set<string>();

  // 1. Apps
  for (const app of apps) {
    const container = containerByApp.get(app.id);
    const idleMs = now.getTime() - app.updatedAt.getTime();

    if (app.status === "QUEUED") {
      if (!app.hasJob && idleMs > cfg.graceMs) actions.push({ kind: "REENQUEUE", id: app.id, attempt: app.attemptCount });
      continue;
    }
    if (!isLiveStatus(app.status)) continue;

    if (!app.hasHeartbeat && idleMs > cfg.graceMs) {
      actions.push({ kind: "FAIL_APP", id: app.id, from: app.status, attempt: app.attemptCount, code: "WORKER_LOST", reason: "No worker is driving this run" });
      failed.add(app.id);
      if (container) actions.push({ kind: "KILL_CONTAINER", containerId: container.id, reason: "worker lost" });
      continue;
    }
    if (app.status === "AWAITING_HUMAN" && app.awaitingHumanSince) {
      const waited = now.getTime() - app.awaitingHumanSince.getTime();
      if (waited > cfg.humanWaitTimeoutMs + cfg.graceMs) {
        actions.push({ kind: "FAIL_APP", id: app.id, from: app.status, attempt: app.attemptCount, code: "HUMAN_TIMEOUT", reason: "Timed out waiting for a human" });
        failed.add(app.id);
        if (container) actions.push({ kind: "KILL_CONTAINER", containerId: container.id, reason: "human timeout" });
        continue;
      }
    }
    if (!container && idleMs > cfg.graceMs) {
      actions.push({ kind: "FAIL_APP", id: app.id, from: app.status, attempt: app.attemptCount, code: "RUNNER_LOST", reason: "Runner container is gone" });
      failed.add(app.id);
    }
  }

  // 2. Containers
  for (const c of containers) {
    // A look-only form read (worker/xray) has no application id; its own job removes it, the deadline is the backstop.
    if (c.kind === "look") {
      const done = c.state === "exited" || c.state === "dead";
      if (done || (c.deadline && c.deadline.getTime() < now.getTime())) actions.push({ kind: "KILL_CONTAINER", containerId: c.id, reason: "form read over" });
      continue;
    }
    const app = c.appId ? appById.get(c.appId) : undefined;
    let reason: string | null = null;
    if (!app) reason = "no matching application";
    else if (failed.has(app.id)) continue; // already handled above
    else if (!isLiveStatus(app.status)) reason = `application is ${app.status}`;
    else if (c.attempt !== app.attemptCount) reason = "stale attempt";
    else if (app.containerId && app.containerId !== c.id) reason = "container id mismatch";
    else if (c.state !== "running") reason = `container is ${c.state}`;
    else if (c.deadline && c.deadline.getTime() < now.getTime()) reason = "past deadline";
    if (reason) actions.push({ kind: "KILL_CONTAINER", containerId: c.id, reason });
  }
  return actions;
}
