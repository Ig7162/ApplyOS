import { inArray } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { applications, type ApplicationStatus } from "@/db/schema";
import { TransitionConflictError, transitionApplication, type Db } from "@/db/application-transitions";
import { recoveriesSoFar } from "@/db/returns";
import { MAX_RECOVERIES, RECOVERY_DELAYS_MS } from "@/domain/recovery";
import { parkLost } from "./park-lost";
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
  | { kind: "REQUEUE"; id: string; attempt: number; delayMs: number }
  /** Kept with everything saved, as PREPARED. */
  | { kind: "PARK"; id: string; from: "RUNNING" | "AWAITING_HUMAN"; attempt: number }
  /** The site confirmed an automatic submission but the status was never written. */
  | { kind: "SUBMITTED"; id: string; from: "RUNNING" | "AWAITING_HUMAN"; attempt: number }
  | { kind: "FAIL"; id: string; from: "RUNNING" | "AWAITING_HUMAN"; attempt: number; reason: string };

/**
 * Pure: at worker startup no run is driven by this process, so a RUNNING / AWAITING_HUMAN application whose runner
 * container no longer exists can never finish on its own. RUNNING starts again from its checkpoint (domain/recovery.ts:
 * at most twice, spaced); a run that was waiting for the user, or out of restarts, is kept as prepared. Applications
 * whose container still exists are left to the reaper. `recoveries` counts the restarts of each chain so far.
 * `pressed` holds the applications where ApplyOS pressed Submit (value: the site confirmed it): never re-queued.
 */
export function decideStartupRecovery(
  containers: ManagedContainer[],
  apps: RecoverApp[],
  recoveries: ReadonlyMap<string, number> = new Map(),
  pressed: ReadonlyMap<string, boolean> = new Map(),
): RecoverAction[] {
  const alive = new Set(containers.filter((c) => c.state === "running" && c.appId !== null).map((c) => `${c.appId}:${c.attempt}`));
  const actions: RecoverAction[] = [];
  for (const a of apps) {
    if (a.status !== "RUNNING" && a.status !== "AWAITING_HUMAN") continue;
    if (alive.has(`${a.id}:${a.attemptCount}`)) continue;
    const n = recoveries.get(a.id) ?? 0;
    if (pressed.get(a.id)) actions.push({ kind: "SUBMITTED", id: a.id, from: a.status, attempt: a.attemptCount });
    else if (pressed.has(a.id)) actions.push({ kind: "FAIL", id: a.id, from: a.status, attempt: a.attemptCount, reason: SUBMIT_UNKNOWN_MESSAGE });
    else if (a.status === "RUNNING" && n < MAX_RECOVERIES) actions.push({ kind: "REQUEUE", id: a.id, attempt: a.attemptCount, delayMs: RECOVERY_DELAYS_MS[n] ?? 0 });
    else actions.push({ kind: "PARK", id: a.id, from: a.status, attempt: a.attemptCount });
  }
  return actions;
}

export interface RecoverDeps {
  db: Db;
  redis: Redis;
  docker: DockerClient;
  workerHostId: string;
  /** Enqueues the run job for (id, attempt), after `delayMs`. */
  enqueue(id: string, attempt: number, delayMs?: number): Promise<void>;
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

  const recoveries = new Map<string, number>();
  for (const a of apps) recoveries.set(a.id, await recoveriesSoFar(d.db, a.id));

  const publish = (x: { id: string; status: string; attemptCount: number }) =>
    void d.redis.publish(APP_STATUS_CHANNEL, JSON.stringify({ id: x.id, status: x.status, attempt: x.attemptCount }));
  const pressed = await listAutoSubmitAttempts(d.db, apps.map((a) => a.id));
  const actions = decideStartupRecovery(containers, apps, recoveries, pressed);
  for (const a of actions) {
    try {
      if (a.kind === "SUBMITTED") {
        await transitionApplication(d.db, { id: a.id, from: a.from, to: "SUBMITTED", actor: "SYSTEM", expectedAttempt: a.attempt, message: "Submitted (the site confirmed it)", onCommitted: publish });
        continue;
      }
      if (a.kind === "PARK") {
        await parkLost(d.db, a.id, a.from, a.attempt, publish);
      } else {
        const from = a.kind === "FAIL" ? a.from : "RUNNING";
        await transitionApplication(d.db, {
          id: a.id, from, to: "FAILED", actor: "SYSTEM", expectedAttempt: a.attempt, onCommitted: publish,
          failureCode: "RUNNER_LOST", failureReason: a.kind === "FAIL" ? a.reason : "The browser runner is gone; starting again from the saved place",
        });
      }
      if (a.kind === "REQUEUE") {
        const q = await transitionApplication(d.db, {
          id: a.id, from: "FAILED", to: "QUEUED", actor: "SYSTEM", message: "Re-queued after the runner was lost",
          metadata: { recovery: "RUNNER_LOST" }, onCommitted: publish,
        });
        await d.enqueue(a.id, q.attemptCount, a.delayMs);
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
