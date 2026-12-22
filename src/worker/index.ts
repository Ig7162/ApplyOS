import { readFileSync } from "node:fs";
import path from "node:path";
import { Worker } from "bullmq";
import { chromium } from "playwright-core";
import { db } from "@/db";
import { deleteOldRunReports } from "@/db/run-reports";
import { realClock } from "./ai/pacer";
import { createAiRuntime } from "./ai/session";
import { logger } from "@/lib/logger";
import { createRedis } from "@/lib/redis";
import { QUEUE_APPLICATION_RUN, QUEUE_JOB_SYNC, QUEUE_MAINTENANCE, QUEUE_OUTREACH_SEND } from "@/queue/names";
import { createJobSyncQueue, createOutreachQueue, createRunQueue } from "@/queue/enqueue";
import { jobSyncPayload } from "@/queue/payloads";
import { FORCED_SYNC_MIN_AGE_MS, runJobSync } from "./processors/job-sync";
import { stubFiller } from "./automation/stub-filler";
import { greenhouseFiller } from "./automation/greenhouse-filler";
import { ashbyFiller } from "./automation/ashby-filler";
import { leverFiller } from "./automation/lever-filler";
import { withAgentFallback } from "./automation/form-not-found";
import { createGenericFiller } from "./automation/generic-filler";
import { isFixtureUrl } from "./automation/generic/urls";
import { createSelectFiller } from "./automation/select-filler";
import { loadResumeFile } from "./automation/resume-loader";
import type { PageLike } from "./automation/types";
import { LocalDiskStorage } from "@/lib/storage";
import { createDockerClient } from "./docker/client";
import { loadWorkerEnv } from "./env";
import { abortAllRuns, processApplicationRun, type BrowserHandle } from "./processors/application-run";
import { closeWithin } from "./shutdown";
import { createSmtpMailer } from "./mail/mailer";
import { processOutreachSend } from "./processors/outreach-send";
import { runOutreachReconcile } from "./processors/reconcile-outreach";
import { runReconcile } from "./processors/reconcile-run";
import { recoverLostRuns } from "./processors/recover-startup";
import { enqueueApplicationRun } from "@/queue/enqueue";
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
  const stopSignal = new AbortController();
  // storage-server.ts is `server-only`, so the worker builds its own reader over the same directory.
  const storage = new LocalDiskStorage(path.resolve(process.env.STORAGE_DIR ?? ".data/uploads"));
  // An adapter that cannot find its form hands the page to the agent (which then has no adapters, so it cannot loop).
  const adapters = [greenhouseFiller, ashbyFiller, leverFiller].map((a) => withAgentFallback(a, createGenericFiller()));
  // The stub only drives the local fixture pages; every other unclaimed URL goes to the generic filler.
  const filler = createSelectFiller([...adapters, { ...stubFiller, matches: isFixtureUrl }], createGenericFiller({ adapters }));

  const connectBrowser = async (cdpUrl: string, secret: string): Promise<BrowserHandle> => {
    const browser = await chromium.connectOverCDP(cdpUrl, { headers: { Authorization: `Bearer ${secret}` }, timeout: 30_000 });
    return {
      page: async () => {
        const ctx = browser.contexts()[0] ?? (await browser.newContext());
        const page = ctx.pages()[0] ?? (await ctx.newPage());
        // Below the field timeout plus the stuck grace (8s + 10s), so a blocked Playwright call ends before the actor gives up.
        page.setDefaultTimeout(15_000);
        page.setDefaultNavigationTimeout(30_000);
        return page satisfies PageLike; // compile-time proof that Playwright's Page fits our structural subset
      },
      close: () => browser.close(),
    };
  };

  // Before consuming jobs: runs whose runner vanished while the worker was down (restart, Mac sleep) can never finish.
  await recoverLostRuns({
    db, redis, docker, workerHostId: env.WORKER_HOST_ID, log: logger,
    enqueue: async (id, attempt) => void (await enqueueApplicationRun(runQueue, db, id, attempt)),
  }).catch((e) => logger.error({ err: e }, "startup recovery failed"));

  const ai = createAiRuntime(env, { fetch: (url, init) => fetch(url, init), redis, clock: realClock });
  if (!ai) logger.info("no AI provider configured; the AI step is off");

  const runWorker = new Worker(
    QUEUE_APPLICATION_RUN,
    (job, token) =>
      processApplicationRun(job, token, {
        db, redis, createBlockingRedis: () => createRedis(env.REDIS_URL, { blocking: true }), docker, env, seccompProfileJson,
        filler, ai, loadResume: (key) => loadResumeFile(storage, key), connectBrowser, log: logger, active, shutdown: stopSignal.signal,
      }),
    { connection: bullConn, concurrency: env.MAX_RUNNERS, lockDuration: 60_000, maxStalledCount: 0 },
  );

  const maintWorker = new Worker(
    QUEUE_MAINTENANCE,
    async () => {
      await runReconcile({ db, redis, runQueue, docker, env, log: logger }).catch((e) => logger.error({ err: e }, "reconcile failed"));
      await deleteOldRunReports(db).catch((e) => logger.error({ err: e }, "run report retention failed"));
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
    stopSignal.abort();
    abortAllRuns(active); // runs fail as WORKER_SHUTDOWN and their browsers and containers are removed at once
    const clean = await closeWithin([runWorker.close(), maintWorker.close(), outreachWorker?.close(), jobSyncWorker?.close()]);
    if (!clean) logger.warn("shutdown cap reached; exiting with work still in flight");
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((e) => {
  logger.fatal({ err: e }, "worker crashed on startup");
  process.exit(1);
});
