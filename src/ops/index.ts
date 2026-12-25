/** The "ops" compose service: heals the stack and pulls fixes so nobody has to run commands by hand. No HTTP port. */
import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import { rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { db } from "@/db";
import { deleteOldOpsEvents, recordOpsEvent } from "@/db/ops-events";
import { env } from "@/lib/env";
import { OPS_HEARTBEAT_FILE, touchFile } from "@/lib/heartbeat";
import { logger } from "@/lib/logger";
import {
  OPS_REQUEST_MAX_AGE_MS,
  OPS_REQUESTS_KEY,
  OPS_STATUS_KEY,
  OPS_STATUS_TTL_S,
  opsLogsReplyKey,
  opsRequestSchema,
  parseStored,
  UPDATE_STATUS_KEY,
  UPDATE_TOGGLE_KEY,
  updateStatusSchema,
  WORKER_STALE_MS,
  WORKER_STATUS_KEY,
  workerStatusSchema,
} from "@/lib/ops-protocol";
import { createRedis } from "@/lib/redis";
import { clearWorkerDrain, requestWorkerDrain } from "@/lib/worker-drain";
import { DRAIN_ACK_SLACK_MS, DRAIN_MAX_MS, drainMs } from "@/domain/drain-plan";
import { createRunQueue, enqueueApplicationRun } from "@/queue/enqueue";
import { createDockerClient } from "@/worker/docker/client";
import { recoverStuckRuns } from "@/worker/processors/recover-startup";
import { createOpsDocker } from "./docker";
import { createGit } from "./git";
import { createNightlyImprove } from "./improve-wiring";
import { STUCK_RUN_MS } from "./policy";
import { createOpsService } from "./service";
import { HOLD_FILE, OPS_HOLD_FILE } from "./supervisor";
import { createUpdater } from "./updater";

const run = promisify(execFile);
const SITE = "job-boards.greenhouse.io";
const GATEWAY_HEALTH_URL = "http://gateway:8081/healthz";
/** A pass that has not finished in this long is hung: exit and let Docker restart the service. */
const WATCHDOG_MS = 5 * 60_000;
const PAUSED_FLAG = "applyos:update:paused-runs";
const BAD_COMMIT_KEY = "applyos:update:bad-commit";

const opsEnv = z
  .object({
    AUTO_UPDATE_ENABLED: z.enum(["true", "false", ""]).default(""),
    AUTO_UPDATE_INTERVAL_MIN: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().positive().default(5)),
    RUNNER_IMAGE: z.string().default("applyos-runner:dev"),
    WORKER_HOST_ID: z.string().default("compose"),
    NODE_ENV: z.string().default("development"),
  })
  .parse(process.env);

function tcp(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(5000, () => done(false));
    s.on("connect", () => done(true));
    s.on("error", () => done(false));
  });
}

async function main() {
  const root = process.cwd();
  const redis = createRedis(env.REDIS_URL);
  const blocking = createRedis(env.REDIS_URL, { blocking: true });
  for (const r of [redis, blocking]) r.on("error", (e) => logger.warn({ errName: e.name }, "ops.redis_error"));
  const runQueue = createRunQueue(createRedis(env.REDIS_URL, { blocking: true }));
  const runners = createDockerClient();

  const workerStatus = async () => parseStored(workerStatusSchema, await redis.get(WORKER_STATUS_KEY));
  const ops = createOpsService({
    docker: createOpsDocker(),
    runnerImage: opsEnv.RUNNER_IMAGE,
    now: () => Date.now(),
    workerStatus,
    internet: () => tcp("1.1.1.1", 443),
    hostDns: () => dns.lookup(SITE).then(() => true, () => false),
    requeueStuck: () =>
      recoverStuckRuns(
        {
          db, redis, docker: runners, workerHostId: opsEnv.WORKER_HOST_ID, log: logger,
          enqueue: async (id, attempt, delayMs) => void (await enqueueApplicationRun(runQueue, db, id, attempt, delayMs)),
        },
        STUCK_RUN_MS,
      ),
    record: (e) => recordOpsEvent(db, e),
    publishStatus: async (s) => void (await redis.set(OPS_STATUS_KEY, JSON.stringify(s), "EX", OPS_STATUS_TTL_S)),
    log: logger,
  });

  const holdFile = (scope: "all" | "ops") => path.join(root, scope === "all" ? HOLD_FILE : OPS_HOLD_FILE);
  const pnpm = async (...args: string[]) => void (await run("pnpm", args, { cwd: root, timeout: 5 * 60_000, maxBuffer: 10 * 1024 * 1024 }));
  const resumeRuns = async () => {
    await clearWorkerDrain(redis);
    await runQueue.resume();
    await redis.del(PAUSED_FLAG);
  };
  /** A worker that is not beating has nothing to park and would never answer. */
  const drainWorker = async () => {
    const status = await workerStatus();
    if (!status || Date.now() - status.at > WORKER_STALE_MS) return true;
    return requestWorkerDrain(redis, { timeoutMs: drainMs(process.env.DRAIN_MAX_MS, DRAIN_MAX_MS) + DRAIN_ACK_SLACK_MS });
  };
  const updater = createUpdater({
    git: createGit(root),
    enabled: async () => {
      const toggle = await redis.get(UPDATE_TOGGLE_KEY);
      if (toggle) return toggle === "on";
      return opsEnv.AUTO_UPDATE_ENABLED ? opsEnv.AUTO_UPDATE_ENABLED === "true" : opsEnv.NODE_ENV !== "production";
    },
    pauseRuns: async () => {
      await redis.set(PAUSED_FLAG, "1");
      await runQueue.pause();
    },
    drainWorker,
    resumeRuns,
    hold: async (scope) => writeFile(holdFile(scope), ""),
    release: async (scope) => rm(holdFile(scope), { force: true }),
    writeBuildId: async (id) => writeFile(path.join(root, ".build-id"), `${id}\n`),
    install: () => pnpm("install", "--frozen-lockfile"),
    migrate: () => pnpm("db:migrate"),
    restartServices: async () => {
      await ops.runAction("restart_worker", "auto-update");
      await ops.runAction("restart_gateway", "auto-update");
    },
    // The container's start command installs again; `restart: unless-stopped` brings it back.
    restartSelf: async () => {
      setTimeout(() => process.kill(process.ppid, "SIGTERM"), 1000);
    },
    healthy: async (build) => {
      const status = await workerStatus();
      if (!status || Date.now() - status.at > WORKER_STALE_MS / 3 || (build !== null && status.build !== build)) return false;
      return fetch(GATEWAY_HEALTH_URL, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
    },
    badCommit: () => redis.get(BAD_COMMIT_KEY),
    markBadCommit: async (sha) => void (await redis.set(BAD_COMMIT_KEY, sha)),
    status: async () => parseStored(updateStatusSchema, await redis.get(UPDATE_STATUS_KEY)),
    saveStatus: async (s) => void (await redis.set(UPDATE_STATUS_KEY, JSON.stringify(s))),
    record: (e) => recordOpsEvent(db, e),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: logger,
  });

  // A crash in the middle of an update must not leave the queue paused or reloads held.
  if (await redis.get(PAUSED_FLAG)) await resumeRuns();
  await rm(holdFile("ops"), { force: true });

  // Passes never overlap: cycles and button presses run one after another.
  let chain: Promise<void> = Promise.resolve();
  let lastDone = Date.now();
  const serially = (name: string, work: () => Promise<void>) => {
    chain = chain.then(async () => {
      try {
        await work();
      } catch (e) {
        logger.error({ errName: e instanceof Error ? e.name : "unknown", pass: name }, "ops.pass_failed");
      }
      lastDone = Date.now();
    });
    return chain;
  };

  let updating = false;
  let nextUpdateAt = Date.now() + 60_000;
  const checkForUpdate = async () => {
    if (updating) return;
    updating = true;
    await updater.tick();
    updating = false;
    nextUpdateAt = Date.now() + opsEnv.AUTO_UPDATE_INTERVAL_MIN * 60_000;
  };

  // Off unless IMPROVE_DIGEST_ENABLED=true. Outside the chain: GitHub must not stall the healing loops.
  const improve = createNightlyImprove({ db, redis, docker: createOpsDocker(), log: logger });
  setInterval(() => void improve.tick(), 60_000);
  void improve.tick();
  setInterval(() => void serially("heal", ops.healCycle), 30_000);
  setInterval(() => void serially("fix", ops.fixCycle), 60_000);
  setInterval(() => void serially("retention", () => deleteOldOpsEvents(db)), 24 * 60 * 60_000);
  setInterval(() => {
    // Outside the chain: its own health wait must not stop the healing loops.
    if (Date.now() >= nextUpdateAt) void checkForUpdate();
    if (Date.now() - lastDone > WATCHDOG_MS) {
      logger.fatal("ops.watchdog: a pass is hung; exiting");
      process.kill(process.ppid, "SIGTERM");
      process.exit(1);
    }
    touchFile(OPS_HEARTBEAT_FILE);
  }, 10_000);
  touchFile(OPS_HEARTBEAT_FILE);
  logger.info("ops.started");
  void serially("fix", ops.fixCycle);

  process.on("SIGTERM", () => process.exit(0));
  process.on("SIGINT", () => process.exit(0));

  for (;;) {
    try {
      const popped = await blocking.brpop(OPS_REQUESTS_KEY, 5);
      const request = popped ? parseStored(opsRequestSchema, popped[1]) : null;
      if (!request || Date.now() - request.at > OPS_REQUEST_MAX_AGE_MS) continue;
      if (request.type === "logs") {
        // Not chained: someone is waiting on the page.
        const reply = await ops.workerLogs(request.applicationId);
        await redis.set(opsLogsReplyKey(request.requestId), JSON.stringify(reply), "EX", 60);
      } else if (request.type === "fix") {
        void serially("action", async () => {
          if (request.action === "restart_worker") {
            // Park what it holds first: Docker gives a restart only a few seconds.
            try {
              await drainWorker();
              await ops.runAction(request.action);
            } finally {
              await clearWorkerDrain(redis);
            }
          } else {
            await ops.runAction(request.action);
          }
          await ops.fixCycle();
        });
      } else {
        nextUpdateAt = Date.now();
        void serially("fix", async () => {
          await ops.healCycle();
          await ops.fixCycle();
        });
      }
    } catch (e) {
      logger.warn({ errName: e instanceof Error ? e.name : "unknown" }, "ops.request_failed");
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

main().catch((e) => {
  logger.fatal({ err: e }, "ops crashed on startup");
  process.exit(1);
});
