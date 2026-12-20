import { readFileSync } from "node:fs";
import path from "node:path";
import { Worker } from "bullmq";
import { chromium } from "playwright-core";
import { db } from "@/db";
import { logger } from "@/lib/logger";
import { createRedis } from "@/lib/redis";
import { QUEUE_APPLICATION_RUN, QUEUE_JOB_SYNC, QUEUE_MAINTENANCE, QUEUE_OUTREACH_SEND } from "@/queue/names";
import { createJobSyncQueue, createOutreachQueue, createRunQueue } from "@/queue/enqueue";
import { jobSyncPayload } from "@/queue/payloads";
import { FORCED_SYNC_MIN_AGE_MS, runJobSync } from "./processors/job-sync";
import { stubFiller } from "./automation/stub-filler";
import { greenhouseFiller } from "./automation/greenhouse-filler";
import { createSelectFiller } from "./automation/select-filler";
import { loadResumeFile } from "./automation/resume-loader";
import type { PageLike } from "./automation/types";
import { LocalDiskStorage } from "@/lib/storage";
import { createDockerClient } from "./docker/client";
import { loadWorkerEnv } from "./env";
import { abortAllRuns, processApplicationRun, type BrowserHandle } from "./processors/application-run";
import { createSmtpMailer } from "./mail/mailer";
import { processOutreachSend } from "./processors/outreach-send";
import { runOutreachReconcile } from "./processors/reconcile-outreach";
import { runReconcile } from "./processors/reconcile-run";
import { Queue } from "bullmq";

async function main() {
  const env = loadWorkerEnv();
  if (env.RUNNER_CHROMIUM_NO_SANDBOX) logger.warn("Chromium sandbox disabled (dev only)");
  const seccompProfileJson = JSON.stringify(JSON.parse(readFileSync(env.RUNNER_SECCOMP_PATH, "utf8")));

  const redis = createRedis(env.REDIS_URL);
  const bullConn = createRedis(env.REDIS_URL, { blocking: true });
  const runQueue = createRunQueue(createRedis(env.REDIS_URL, { blocking: true }));
  const maintQueue = new Queue(QUEUE_MAINTENANCE, { connection: createRedis(env.REDIS_URL, { blocking: true }) });
  const outreachQueue = createOutreachQueue(createRedis(env.REDIS_URL, { blocking: true }));
  const docker = createDockerClient();
  const active = new Map<string, AbortController>();
  // storage-server.ts is `server-only`, so the worker builds its own reader over the same directory.
  const storage = new LocalDiskStorage(path.resolve(process.env.STORAGE_DIR ?? ".data/uploads"));
  const filler = createSelectFiller([greenhouseFiller], stubFiller);

  const connectBrowser = async (cdpUrl: string, secret: string): Promise<BrowserHandle> => {
    const browser = await chromium.connectOverCDP(cdpUrl, { headers: { Authorization: `Bearer ${secret}` }, timeout: 30_000 });
    return {
      page: async () => {
        const ctx = browser.contexts()[0] ?? (await browser.newContext());
        const page = ctx.pages()[0] ?? (await ctx.newPage());
        return page satisfies PageLike; // compile-time proof that Playwright's Page fits our structural subset
      },
      close: () => browser.close(),
    };
  };

  const runWorker = new Worker(
    QUEUE_APPLICATION_RUN,
    (job, token) =>
      processApplicationRun(job, token, {
        db, redis, createBlockingRedis: () => createRedis(env.REDIS_URL, { blocking: true }), docker, env, seccompProfileJson,
        filler, loadResume: (key) => loadResumeFile(storage, key), connectBrowser, log: logger, active,
      }),
    { connection: bullConn, concurrency: env.MAX_RUNNERS, lockDuration: 60_000, maxStalledCount: 0 },
  );

  const maintWorker = new Worker(
    QUEUE_MAINTENANCE,
    async () => {
      await runReconcile({ db, redis, runQueue, docker, env, log: logger }).catch((e) => logger.error({ err: e }, "reconcile failed"));
      await runOutreachReconcile({
        db, outreachQueue, log: logger,
        config: { sendDelayMs: env.OUTREACH_SEND_DELAY_MS, sendingTimeoutMs: env.OUTREACH_SENDING_TIMEOUT_MS },
      }).catch((e) => logger.error({ err: e }, "outreach reconcile failed"));
    },
    { connection: createRedis(env.REDIS_URL, { blocking: true }) },
  );
  await maintQueue.upsertJobScheduler("reconcile", { every: 60_000 }, { name: "reconcile" });

  // Without MAIL_SMTP_URL nothing is sent: approved emails wait in the queue until it is configured.
  const mailer = env.MAIL_SMTP_URL ? createSmtpMailer(env.MAIL_SMTP_URL) : null;
  const outreachWorker = mailer
    ? new Worker(
        QUEUE_OUTREACH_SEND,
        (job) =>
          processOutreachSend(job, {
            db, mailer, log: logger,
            fromAddress: env.MAIL_FROM_ADDRESS, bccSelf: env.OUTREACH_BCC_SELF,
          }),
        { connection: createRedis(env.REDIS_URL, { blocking: true }), concurrency: env.OUTREACH_SEND_CONCURRENCY, lockDuration: 60_000, maxStalledCount: 0 },
      )
    : null;
  if (!outreachWorker) logger.warn("MAIL_SMTP_URL is not set: outreach emails will not be sent");
  outreachWorker?.on("failed", (job, err) => logger.error({ jobId: job?.id, err }, "outreach job failed"));

  // Job discovery: one run at a time (concurrency 1); upserts are idempotent if two hosts ever overlap.
  const jobSyncQueue = env.JOB_SYNC_ENABLED ? createJobSyncQueue(createRedis(env.REDIS_URL, { blocking: true })) : null;
  const jobSyncWorker = jobSyncQueue
    ? new Worker(
        QUEUE_JOB_SYNC,
        async (job) => {
          const { force } = jobSyncPayload.parse(job.data ?? {});
          await runJobSync(
            {
              db, log: logger, now: () => new Date(),
              sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
              minAgeMs: Math.floor(env.JOB_SYNC_INTERVAL_MINUTES * 60_000 * 0.9),
              forceMinAgeMs: FORCED_SYNC_MIN_AGE_MS,
              postingStaleDays: env.JOB_POSTING_STALE_DAYS,
              gapMs: env.JOB_SYNC_REQUEST_GAP_MS,
              maxSourcesPerRun: env.JOB_SYNC_MAX_SOURCES_PER_RUN,
              fetcher: { fetch: (url, init) => fetch(url, init), now: () => new Date(), gapMs: env.JOB_SYNC_REQUEST_GAP_MS, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
            },
            force,
          );
        },
        { connection: createRedis(env.REDIS_URL, { blocking: true }), concurrency: 1, lockDuration: 10 * 60_000, maxStalledCount: 0 },
      )
    : null;
  if (jobSyncQueue) {
    await jobSyncQueue.upsertJobScheduler("job-sync", { every: env.JOB_SYNC_INTERVAL_MINUTES * 60_000 }, { name: "sync", data: { force: false } });
  }
  jobSyncWorker?.on("failed", (job, err) => logger.error({ jobId: job?.id, err }, "job sync failed"));

  runWorker.on("failed", (job, err) => logger.error({ jobId: job?.id, err }, "job failed"));
  logger.info({ maxRunners: env.MAX_RUNNERS, host: env.WORKER_HOST_ID }, "worker started");

  let stopping = false;
  const shutdown = async (sig: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ sig }, "shutting down");
    abortAllRuns(active); // runs fail as WORKER_SHUTDOWN and tear down their containers
    await Promise.allSettled([runWorker.close(), maintWorker.close(), outreachWorker?.close(), jobSyncWorker?.close()]);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((e) => {
  logger.fatal({ err: e }, "worker crashed on startup");
  process.exit(1);
});
