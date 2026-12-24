import { and, eq, inArray } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { applicationEvents, applications, type ApplicationStatus } from "@/db/schema";
import { TransitionConflictError, transitionApplication, type Db } from "@/db/application-transitions";
import { listAutoSubmitAttempts } from "@/db/submissions";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { APP_STATUS_CHANNEL, heartbeatKey } from "@/lib/redis";
import type { DockerClient, ManagedContainer } from "../docker/client";

export interface RecoverApp {
  id: string;
  status: ApplicationStatus;
  attemptCount: number;
}

export type RecoverAction =
  | { kind: "REQUEUE"; id: string; attempt: number }
  /** The site confirmed an automatic submission but the status was never written. */
  | { kind: "SUBMITTED"; id: string; from: "RUNNING" | "AWAITING_HUMAN"; attempt: number }
  | { kind: "FAIL"; id: string; from: "RUNNING" | "AWAITING_HUMAN"; attempt: number; reason: string };

export const RUNNER_LOST_MESSAGE =
  "The browser runner for this application disappeared (Docker or the computer restarted). Retry the application to start a fresh run.";

/**
 * Pure: at worker startup no run is driven by this process, so a RUNNING / AWAITING_HUMAN application whose runner
 * container no longer exists can never finish. RUNNING is re-queued once (the filler never submits on its own, so a
 * re-run is safe); AWAITING_HUMAN fails with RUNNER_LOST because the human's browser state is gone. Applications whose
 * container still exists are left to the reaper. `alreadyRequeued` holds ids that were recovered this way before.
 * `pressed` holds the applications where ApplyOS pressed Submit (value: the site confirmed it): never re-queued.
 */
export function decideStartupRecovery(
  containers: ManagedContainer[],
  apps: RecoverApp[],
  alreadyRequeued: ReadonlySet<string>,
  pressed: ReadonlyMap<string, boolean> = new Map(),
): RecoverAction[] {
  const alive = new Set(containers.filter((c) => c.state === "running" && c.appId !== null).map((c) => `${c.appId}:${c.attempt}`));
  const actions: RecoverAction[] = [];
  for (const a of apps) {
    if (a.status !== "RUNNING" && a.status !== "AWAITING_HUMAN") continue;
    if (alive.has(`${a.id}:${a.attemptCount}`)) continue;
    if (pressed.get(a.id)) actions.push({ kind: "SUBMITTED", id: a.id, from: a.status, attempt: a.attemptCount });
    else if (pressed.has(a.id)) actions.push({ kind: "FAIL", id: a.id, from: a.status, attempt: a.attemptCount, reason: SUBMIT_UNKNOWN_MESSAGE });
    else if (a.status === "RUNNING" && !alreadyRequeued.has(a.id)) actions.push({ kind: "REQUEUE", id: a.id, attempt: a.attemptCount });
    else actions.push({ kind: "FAIL", id: a.id, from: a.status, attempt: a.attemptCount, reason: RUNNER_LOST_MESSAGE });
  }
  return actions;
}

export interface RecoverDeps {
  db: Db;
  redis: Redis;
  docker: DockerClient;
  workerHostId: string;
  /** Enqueues the run job for (id, attempt). */
  enqueue(id: string, attempt: number): Promise<void>;
  log: Logger;
}

/** Runs once before the worker starts consuming. Idempotent: every step is a compare-and-swap on status and attempt. */
export async function recoverLostRuns(d: RecoverDeps, only?: (app: RecoverApp & { updatedAt: Date }) => Promise<boolean>): Promise<RecoverAction[]> {
  let containers: ManagedContainer[];
  try {
    containers = await d.docker.listManaged(d.workerHostId);
  } catch (e) {
    // Without a reliable container list every run would look lost. Skip; the reaper still covers it later.
    d.log.error({ err: e }, "startup recovery skipped: cannot list runner containers");
    return [];
  }
  const rows = await d.db
    .select({ id: applications.id, status: applications.status, attemptCount: applications.attemptCount, updatedAt: applications.updatedAt })
    .from(applications)
    .where(inArray(applications.status, ["RUNNING", "AWAITING_HUMAN"]));
  const wanted = only ? await Promise.all(rows.map(only)) : null;
  const apps = wanted ? rows.filter((_, i) => wanted[i]) : rows;
  if (apps.length === 0) return [];

  const events = await d.db
    .select({ applicationId: applicationEvents.applicationId, metadata: applicationEvents.metadata })
    .from(applicationEvents)
    .where(and(inArray(applicationEvents.applicationId, apps.map((a) => a.id)), eq(applicationEvents.toStatus, "QUEUED")));
  const already = new Set(events.filter((e) => (e.metadata as Record<string, unknown> | null)?.recovery === "RUNNER_LOST").map((e) => e.applicationId));

  const publish = (x: { id: string; status: string; attemptCount: number }) =>
    void d.redis.publish(APP_STATUS_CHANNEL, JSON.stringify({ id: x.id, status: x.status, attempt: x.attemptCount }));
  const pressed = await listAutoSubmitAttempts(d.db, apps.map((a) => a.id));
  const actions = decideStartupRecovery(containers, apps, already, pressed);
  for (const a of actions) {
    try {
      if (a.kind === "SUBMITTED") {
        await transitionApplication(d.db, { id: a.id, from: a.from, to: "SUBMITTED", actor: "SYSTEM", expectedAttempt: a.attempt, message: "Submitted (the site confirmed it)", onCommitted: publish });
        continue;
      }
      const from = a.kind === "FAIL" ? a.from : "RUNNING";
      await transitionApplication(d.db, {
        id: a.id, from, to: "FAILED", actor: "SYSTEM", expectedAttempt: a.attempt, onCommitted: publish,
        failureCode: "RUNNER_LOST", failureReason: a.kind === "FAIL" ? a.reason : "Runner container is gone after a restart; re-queued once",
      });
      if (a.kind === "REQUEUE") {
        const q = await transitionApplication(d.db, {
          id: a.id, from: "FAILED", to: "QUEUED", actor: "SYSTEM", message: "Re-queued after the runner was lost",
          metadata: { recovery: "RUNNER_LOST" }, onCommitted: publish,
        });
        await d.enqueue(a.id, q.attemptCount);
      }
      d.log.warn({ applicationId: a.id, action: a.kind }, "startup recovery: runner lost");
    } catch (e) {
      if (e instanceof TransitionConflictError) continue; // state moved on; fine
      d.log.error({ err: e, applicationId: a.id }, "startup recovery action failed");
    }
  }
  return actions;
}

/**
 * For the ops service while workers are running: only RUNNING applications that have not changed for `idleMs` and that no
 * live worker is heartbeating (and, as at startup, whose container is gone). Returns how many were recovered.
 */
export async function recoverStuckRuns(d: RecoverDeps, idleMs: number, now = new Date()): Promise<number> {
  const actions = await recoverLostRuns(
    d,
    async (a) => a.status === "RUNNING" && now.getTime() - a.updatedAt.getTime() > idleMs && (await d.redis.exists(heartbeatKey(a.id))) === 0,
  );
  return actions.length;
}
