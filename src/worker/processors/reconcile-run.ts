import { inArray } from "drizzle-orm";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { applications } from "@/db/schema";
import { TransitionConflictError, transitionApplication, type Db } from "@/db/application-transitions";
import { getAutoSubmitAttempt } from "@/db/submissions";
import { enqueueApplicationRun } from "@/queue/enqueue";
import { APP_STATUS_CHANNEL } from "@/lib/redis";
import type { DockerClient } from "../docker/client";
import type { WorkerEnv } from "../env";
import { heartbeatKey } from "./application-run";
import { decideReconcile, type ReconcileApp } from "./reconcile";

export interface ReconcileDeps {
  db: Db;
  redis: Redis;
  runQueue: Queue;
  docker: DockerClient;
  env: WorkerEnv;
  log: Logger;
}

/** Executes decideReconcile(): thin I/O around the pure decision function. */
export async function runReconcile(d: ReconcileDeps, now = new Date()) {
  const containers = await d.docker.listManaged(d.env.WORKER_HOST_ID);
  const rows = await d.db
    .select({
      id: applications.id, status: applications.status, attemptCount: applications.attemptCount,
      containerId: applications.containerId, awaitingHumanSince: applications.awaitingHumanSince, updatedAt: applications.updatedAt,
      overnightHold: applications.overnightHold, overnightNight: applications.overnightNight,
    })
    .from(applications)
    .where(inArray(applications.status, ["QUEUED", "RUNNING", "AWAITING_HUMAN"]));

  const apps: ReconcileApp[] = await Promise.all(
    rows.map(async (r) => ({
      ...r,
      hasHeartbeat: (await d.redis.exists(heartbeatKey(r.id))) === 1,
      // Held for tonight and not yet released: it has no job on purpose.
      hasJob: r.status === "QUEUED" && !(r.overnightHold && r.overnightNight === null) ? Boolean(await d.runQueue.getJob(r.id)) : true,
    })),
  );

  const actions = decideReconcile(containers, apps, now, { humanWaitTimeoutMs: d.env.HUMAN_WAIT_TIMEOUT_MS, graceMs: 120_000 });
  for (const a of actions) {
    try {
      if (a.kind === "KILL_CONTAINER") {
        d.log.warn({ containerId: a.containerId, reason: a.reason }, "reaper: removing container");
        await d.docker.stopAndRemove(a.containerId);
      } else if (a.kind === "FAIL_APP" && (await getAutoSubmitAttempt(d.db, a.id))?.confirmed) {
        await transitionApplication(d.db, {
          id: a.id, from: a.from, to: "SUBMITTED", actor: "SYSTEM", expectedAttempt: a.attempt, message: "Submitted (the site confirmed it)",
          onCommitted: (x) => void d.redis.publish(APP_STATUS_CHANNEL, JSON.stringify({ id: x.id, status: x.status, attempt: x.attemptCount })),
        });
      } else if (a.kind === "FAIL_APP") {
        d.log.warn({ applicationId: a.id, code: a.code }, "reaper: failing application");
        await transitionApplication(d.db, {
          id: a.id, from: a.from, to: "FAILED", actor: "SYSTEM", failureCode: a.code, failureReason: a.reason, expectedAttempt: a.attempt,
          onCommitted: (x) => void d.redis.publish(APP_STATUS_CHANNEL, JSON.stringify({ id: x.id, status: x.status, attempt: x.attemptCount })),
        });
      } else {
        d.log.warn({ applicationId: a.id }, "reaper: re-enqueueing orphaned QUEUED application");
        await enqueueApplicationRun(d.runQueue, d.db, a.id, a.attempt);
      }
    } catch (e) {
      if (e instanceof TransitionConflictError) continue; // state moved on; fine
      d.log.error({ err: e, action: a.kind }, "reaper action failed");
    }
  }
  return actions;
}
