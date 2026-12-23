/** Connects the nightly job to the database, Redis, the worker log and GitHub. */
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { recordOpsEvent } from "@/db/ops-events";
import { createGithubClient, parseRepo } from "@/lib/github";
import { buildImprovementDigest, parseWorkerLog, type LogRecord } from "@/lib/improvement-digest";
import { IMPROVE_STATE_KEY, improveStateSchema } from "@/lib/improvement-status";
import { parseStored } from "@/lib/ops-protocol";
import type { OpsDocker } from "./docker";
import { createImproveJob, parseImproveEnv } from "./improve";
import { collectDigestFacts } from "./improvement-queries";

const LOG_TAIL = 100_000;

export function createNightlyImprove(deps: { db: Db; redis: Redis; docker: OpsDocker; log: Logger; env?: Record<string, string | undefined> }) {
  const config = parseImproveEnv(deps.env ?? process.env);
  const repo = parseRepo(config.repo);

  async function workerLog(since: Date): Promise<LogRecord[] | null> {
    try {
      const workers = (await deps.docker.listServices()).filter((s) => s.service === "worker");
      const worker = workers.find((s) => s.state === "running") ?? workers[0];
      if (!worker) return null;
      return parseWorkerLog(await deps.docker.logs(worker.id, LOG_TAIL, Math.floor(since.getTime() / 1000)));
    } catch (e) {
      deps.log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "ops.improve_logs_failed");
      return null;
    }
  }

  return createImproveJob({
    enabled: config.enabled,
    hour: config.hour,
    now: () => new Date(),
    loadState: async () => parseStored(improveStateSchema, await deps.redis.get(IMPROVE_STATE_KEY)),
    saveState: async (s) => void (await deps.redis.set(IMPROVE_STATE_KEY, JSON.stringify(s))),
    build: async (since, now) => {
      const logs = await workerLog(since);
      const facts = await collectDigestFacts(deps.db, since);
      return buildImprovementDigest({ ...facts, generatedAt: now, logs: logs ?? [], logsRead: logs !== null });
    },
    github: config.token && repo ? createGithubClient({ token: config.token, repo }) : null,
    record: (e) => recordOpsEvent(deps.db, e),
    log: deps.log,
  });
}
