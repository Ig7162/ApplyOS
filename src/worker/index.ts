import { createTabs, type TabPage } from "./automation/tabs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Worker } from "bullmq";
import { chromium } from "playwright-core";
import { db } from "@/db";
import { deleteOldRunReports } from "@/db/run-reports";
import { sweepSentRecords } from "@/db/sent-records";
import { deleteOldQuestions } from "@/db/question-bank";
import { deleteOldFailureSnapshots } from "@/db/failure-snapshots";
import { deleteOldRunSteps } from "@/db/run-timeline";
import { expirePreparedAnswers, purgeDiscarded } from "@/db/prepared";
import { deleteOldScreenshots } from "@/db/submissions";
import { sweepQuestionCrops } from "@/db/question-crops";
import { realClock } from "./ai/pacer";
import { createAiRuntime } from "./ai/session";
import { logger } from "@/lib/logger";
import { createPushSender } from "@/lib/push";
import { loadPushEnv } from "@/lib/push-env";
import { startHeartbeat, touchFile, WORKER_HEARTBEAT_FILE } from "@/lib/heartbeat";
import { WORKER_BEAT_MS, WORKER_STATUS_KEY, type WorkerStatus } from "@/lib/ops-protocol";
import { createRedis } from "@/lib/redis";
import { QUEUE_APPLICATION_RUN, QUEUE_JOB_FEED, QUEUE_JOB_SYNC, QUEUE_MAINTENANCE, QUEUE_OUTREACH_SEND, QUEUE_OVERNIGHT, QUEUE_REFERRAL_DRAFT, QUEUE_RESUME_TAILOR, QUEUE_XRAY, BULLET_REWRITE_JOB, STARTUP_DISCOVERY_JOB } from "@/queue/names";
import { runClosingSoon } from "./processors/closing-soon";
import { createJobFeedQueue, createJobSyncQueue, createOutreachQueue, createResumeTailorQueue, createRunQueue, createXrayQueue, enqueueXrayLook } from "@/queue/enqueue";
import { jobSyncPayload } from "@/queue/payloads";
import { FORCED_SYNC_MIN_AGE_MS, runJobSync } from "./processors/job-sync";
import { runFeedDiscovery, runJobFeed } from "./processors/job-feed";
import { GITHUB_LISTS_INTERVAL_MS, runGithubLists } from "./processors/github-lists";
import { runSimplifyFeed } from "./processors/simplify-feed";
import { runTheirStackFeed } from "./processors/theirstack-feed";
import { configureTheirStack } from "@/db/theirstack";
import { runStartupDiscovery } from "./processors/startup-discovery";
import { stubFiller } from "./automation/stub-filler";
import { denyPermissionPrompts } from "./automation/permissions";
import { greenhouseFiller, isGreenhouseHost } from "./automation/greenhouse-filler";
import { ashbyFiller } from "./automation/ashby-filler";
import { leverFiller } from "./automation/lever-filler";
import { withAgentFallback } from "./automation/form-not-found";
import { createGenericFiller } from "./automation/generic-filler";
import { isFixtureUrl } from "./automation/generic/urls";
import { createSelectFiller } from "./automation/select-filler";
import { withEyes } from "./automation/eyes/with-eyes";
import { loadResumeFile } from "./automation/resume-loader";
import { createJinaFetcher } from "@/lib/job-posting-fetcher";
import { createRunTailoring, processBulletRewrite, processResumeTailor } from "./processors/resume-tailor";
import { processPortfolioPolish } from "./processors/portfolio-polish";
import { processSkillPlan } from "./processors/skill-plan";
import { SKILL_PLAN_JOB } from "@/queue/skill-plan";
import { PORTFOLIO_POLISH_JOB } from "@/queue/portfolio";
import { processCompanyBrief } from "./processors/company-brief";
import { COMPANY_BRIEF_JOB } from "@/queue/company-brief";
import { processScreeningPanel } from "./processors/screening-panel";
import { SCREENING_PANEL_JOB } from "@/queue/screening-panel";
import { processHiringFind, processHiringNote } from "./processors/hiring-manager";
import { HIRING_FIND_JOB, HIRING_NOTE_JOB } from "@/queue/hiring-manager";
import { LocalDiskStorage } from "@/lib/storage";
import { createDockerClient } from "./docker/client";
import { loadWorkerEnv } from "./env";
import { processReferralDraft } from "./processors/referral-draft";
import { createRunCoverLetters, processCoverLetter } from "./processors/cover-letter";
import { COVER_LETTER_JOB } from "@/queue/cover-letter";
import { abortAllRuns, processApplicationRun, type BrowserHandle } from "./processors/application-run";
import { closeWithin } from "./shutdown";
import { createDrain } from "./drain";
import { createDrainWatch } from "./drain-watch";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { MAIL_TEST_JOB } from "@/queue/names";
import { connectGmail } from "./mail/imap";
import { processMailTest } from "./processors/mail-test";
import { createRunMail } from "./processors/mail-verification";
import { recordOpsEvent } from "@/db/ops-events";
import { pausedForUpdateMessage } from "@/domain/push-messages";
import { createSmtpMailer } from "./mail/mailer";
import { runOvernight } from "./processors/overnight";
import { runDeckSweep } from "./processors/deck-push";
import { reportKeyring } from "@/lib/report-keyring";
import { processOutreachSend } from "./processors/outreach-send";
import { runOutreachReconcile } from "./processors/reconcile-outreach";
import { runReconcile } from "./processors/reconcile-run";
import { deleteExpiredConsents } from "@/db/consent-grants";
import { sweepReturns } from "@/db/returns";
import { followSignIns } from "@/lib/workday-sign-in";
import { heartbeatKey } from "@/lib/redis";
import { recoverLostRuns } from "./processors/recover-startup";
import { deleteOldXrays } from "@/db/xray";
import { deleteOldSiteOutcomes } from "@/db/site-readiness";
import { createLookTurns } from "@/domain/look-turns";
import { processXrayLook, removeLeftoverLooks, sweepXrays } from "./xray/processor";
import { createFormKeeper } from "./xray/form-copy";
import { deleteOldFormCopies } from "@/db/form-copies";
import { enqueueApplicationRun, enqueueOrWakeRun } from "@/queue/enqueue";
import { Queue } from "bullmq";

const THEIRSTACK_INTERVAL_MS = 10 * 60_000;

async function main() {
  const bootAt = Date.now();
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
  // A company page the agent ends up on may hold the Greenhouse iframe: that hosted form still goes to its adapter.
  const embedded = { ...withAgentFallback(greenhouseFiller, createGenericFiller()), matches: isGreenhouseHost };
  const adapters = [greenhouseFiller, ashbyFiller, leverFiller].map((a) => withAgentFallback(a, createGenericFiller({ adapters: [embedded] })));
  // The stub only drives the local fixture pages; every other unclaimed URL goes to the generic filler.
  const filler = withEyes(createSelectFiller([...adapters, { ...stubFiller, matches: isFixtureUrl }], createGenericFiller({ adapters })), { vision: env.VISION_HELP });

  const connectBrowser = async (cdpUrl: string, secret: string): Promise<BrowserHandle> => {
    const browser = await chromium.connectOverCDP(cdpUrl, { headers: { Authorization: `Bearer ${secret}` }, timeout: 30_000 });
    await denyPermissionPrompts(browser);
    const handle: BrowserHandle = {
      page: async () => {
        const ctx = browser.contexts()[0] ?? (await browser.newContext());
        const page = ctx.pages()[0] ?? (await ctx.newPage());
        // Below the field timeout plus the stuck grace (8s + 10s), so a blocked Playwright call ends before the actor gives up.
        const bound = (p: typeof page) => {
          p.setDefaultTimeout(15_000);
          p.setDefaultNavigationTimeout(30_000);
        };
        bound(page);
        // `satisfies` is the compile-time proof that Playwright's Page fits our structural subset.
        handle.tabs ??= createTabs(
          page satisfies TabPage,
          (listener) =>
            ctx.on("page", (opened) => {
              bound(opened);
              listener(opened);
            }),
          async () => {
            const opened = await ctx.newPage();
            bound(opened);
            return opened;
          },
        );
        return handle.tabs.page;
      },
      close: async () => {
        await handle.tabs?.closeOthers();
        await browser.close();
      },
    };
    return handle;
  };

  const lookTurns = createLookTurns();
  const xrayQueue = createXrayQueue(createRedis(env.REDIS_URL, { blocking: true }));
  const enqueueLook = async (id: string) => void (await enqueueXrayLook(xrayQueue, id));
  await removeLeftoverLooks({ docker, workerHost: env.WORKER_HOST_ID }).catch((e) => logger.warn({ errName: e instanceof Error ? e.name : "unknown" }, "leftover look removal failed"));

  // Before consuming jobs: runs whose runner vanished while the worker was down (restart, Mac sleep) can never finish.
  await recoverLostRuns({
    db, redis, docker, workerHostId: env.WORKER_HOST_ID, log: logger,
    enqueue: async (id, attempt, delayMs) => void (await enqueueApplicationRun(runQueue, db, id, attempt, delayMs)),
  }).catch((e) => logger.error({ err: e }, "startup recovery failed"));

  const ai = createAiRuntime(env, { fetch: (url, init) => fetch(url, init), redis, clock: realClock });
  if (!ai) logger.info("no AI provider configured; the AI step is off");

  const pushEnv = loadPushEnv();
  if (!pushEnv.vapid && pushEnv.problem) logger.warn({ problem: pushEnv.problem }, "push notifications are off");
  const push = createPushSender({ db, vapid: pushEnv.vapid, log: logger });

  // Tailoring writes a whole resume, so it gets a longer model timeout than a form answer.
  const tailorAi = createAiRuntime(env, { fetch: (url, init) => fetch(url, init), redis, clock: realClock, timeoutMs: 90_000 });
  const tailorQueue = createResumeTailorQueue(createRedis(env.REDIS_URL, { blocking: true }));
  const tailoring = createRunTailoring({ db, storage, queue: tailorQueue, ai: tailorAi, log: logger, timeoutMs: env.TAILOR_INLINE_TIMEOUT_MS });
  const coverLetters = createRunCoverLetters({ db, redis, ai: tailorAi, queue: tailorQueue, log: logger, timeoutMs: env.TAILOR_INLINE_TIMEOUT_MS });
  const tailorWorker = new Worker(
    QUEUE_RESUME_TAILOR,
    (job) =>
      job.name === MAIL_TEST_JOB
        ? processMailTest(job, { db, connect: connectGmail, keyring: usableVaultKeyring(), log: logger })
        : job.name === HIRING_FIND_JOB || job.name === HIRING_NOTE_JOB
        ? (job.name === HIRING_FIND_JOB ? processHiringFind : processHiringNote)(job, {
            db, redis, ai: tailorAi, log: logger, signal: stopSignal.signal,
            fetcher: env.JOB_POSTING_FETCH ? createJinaFetcher({ apiKey: env.JINA_API_KEY, timeoutMs: 12_000 }) : null,
          })
        : job.name === COVER_LETTER_JOB
        ? processCoverLetter(job, { db, redis, ai: tailorAi, log: logger, signal: stopSignal.signal })
        : job.name === SKILL_PLAN_JOB
        ? processSkillPlan(job, { db, ai: tailorAi, log: logger, signal: stopSignal.signal })
        : job.name === SCREENING_PANEL_JOB
        ? processScreeningPanel(job, { db, redis, ai: tailorAi, keyring: reportKeyring(), log: logger, signal: stopSignal.signal })
        : job.name === COMPANY_BRIEF_JOB
        ? processCompanyBrief(job, {
            db, redis, ai: tailorAi, log: logger, signal: stopSignal.signal,
            fetcher: env.JOB_POSTING_FETCH ? createJinaFetcher({ apiKey: env.JINA_API_KEY, timeoutMs: 12_000 }) : null,
          })
        : job.name === PORTFOLIO_POLISH_JOB
        ? processPortfolioPolish(job, { db, redis, ai: tailorAi, log: logger, signal: stopSignal.signal })
        : job.name === BULLET_REWRITE_JOB
        ? processBulletRewrite(job, { db, redis, ai: tailorAi, log: logger, signal: stopSignal.signal })
        : processResumeTailor(job, {
        db, storage, ai: tailorAi, log: logger, signal: stopSignal.signal,
        fetcher: env.JOB_POSTING_FETCH ? createJinaFetcher({ apiKey: env.JINA_API_KEY, timeoutMs: 12_000 }) : null,
      }),
    { connection: createRedis(env.REDIS_URL, { blocking: true }), concurrency: 3, lockDuration: 5 * 60_000, maxStalledCount: 0 },
  );
  tailorWorker.on("failed", (job, err) => logger.error({ jobId: job?.id, errName: err.name }, "resume tailor job failed"));

  // Referral asks already hold a template; this only rewrites them when a provider is configured.
  const referralWorker = new Worker(
    QUEUE_REFERRAL_DRAFT,
    (job) => processReferralDraft(job, { db, ai, log: logger, signal: stopSignal.signal }),
    { connection: createRedis(env.REDIS_URL, { blocking: true }), concurrency: 1, lockDuration: 5 * 60_000, maxStalledCount: 0 },
  );
  referralWorker.on("failed", (job, err) => logger.error({ jobId: job?.id, errName: err.name }, "referral draft job failed"));

  // A restart parks or re-queues live runs instead of ending them (drain.ts).
  const drain = createDrain({
    graceMs: env.DRAIN_RUNNING_GRACE_MS,
    maxMs: env.DRAIN_MAX_MS,
    pause: () => runWorker.pause(true),
    report: async ({ parked, requeued, finished, ended, ms }, parkedByUser) => {
      logger.info({ parked, requeued, finished, ended, ms }, "worker.drain");
      if (parked === 0) return;
      await recordOpsEvent(db, { check: "update-drain", action: "pause", result: `Paused ${parked} waiting application${parked === 1 ? "" : "s"} for the update` });
      await Promise.all([...parkedByUser].map(([userId, n]) => push(userId, pausedForUpdateMessage(n))));
    },
    onError: (step, e) => logger.warn({ step, errName: e instanceof Error ? e.name : "unknown" }, "worker.drain_step_failed"),
  });

  // The verification inbox: connected to only while a run waits for an emailed code or link.
  const mail = createRunMail({ db, connect: connectGmail, log: logger });

  const runWorker = new Worker(
    QUEUE_APPLICATION_RUN,
    (job, token) =>
      drain.track(
        processApplicationRun(job, token, {
          db, redis, createBlockingRedis: () => createRedis(env.REDIS_URL, { blocking: true }), docker, env, seccompProfileJson,
          filler, ai, loadResume: (key) => loadResumeFile(storage, key), connectBrowser, log: logger, active, shutdown: stopSignal.signal, tailoring, coverLetters, storage, push, drain, mail, batch: true, readiness: true, xray: { keyring: reportKeyring(), enqueueLook }, turns: lookTurns,
        }),
      ),
    { connection: bullConn, concurrency: env.MAX_RUNNERS, lockDuration: 60_000, maxStalledCount: 0 },
  );

  // Look-only form reads. One browser read at a time (turns); the concurrency lets published questions pass it.
  const xrayWorker = new Worker(
    QUEUE_XRAY,
    (job, token) =>
      processXrayLook(job, token, {
        db, redis, docker, env, seccompProfileJson, connectBrowser, aiOn: ai !== null, keyring: reportKeyring(),
        dailyLimit: env.XRAY_DAILY_LIMIT, log: logger, push, draining: () => drain.draining(), shutdown: stopSignal.signal,
        wakeRun: (id, attempt) => enqueueOrWakeRun(runQueue, db, id, attempt),
        turns: lookTurns,
        keepForm: env.FORM_LIBRARY ? createFormKeeper({ db, keyring: reportKeyring(), log: logger }) : undefined,
      }),
    { connection: createRedis(env.REDIS_URL, { blocking: true }), concurrency: 3, lockDuration: 3 * 60_000, maxStalledCount: 1 },
  );
  xrayWorker.on("failed", (job, err) => logger.error({ jobId: job?.id, errName: err.name }, "form read job failed"));

  const maintWorker = new Worker(
    QUEUE_MAINTENANCE,
    async (job) => {
      if (job.name === "closing-soon") {
        await runClosingSoon({ db, log: logger, now: () => new Date(), queue: runQueue });
        return;
      }
      await runReconcile({ db, redis, runQueue, docker, env, log: logger }).catch((e) => logger.error({ err: e }, "reconcile failed"));
      if (!drain.draining()) await sweepXrays({ db, enqueueLook }).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "form read sweep failed"));
      // Backstop for "comes back by itself": answers given anywhere the web app did not queue them itself.
      if (!drain.draining()) {
        await (async () => {
          await deleteExpiredConsents(db);
          const back = await sweepReturns(db, reportKeyring(), { busy: async (id) => (await redis.exists(heartbeatKey(id))) === 1 });
          for (const r of back) await enqueueApplicationRun(runQueue, db, r.applicationId, r.attemptCount);
          if (back.length > 0) logger.info({ returned: back.length }, "returns.sweep");
        })().catch((e: unknown) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "return sweep failed"));
        // "Sign in to all": the others at an employer, once its account has signed in.
        await (async () => {
          const { reopened } = await followSignIns(db, redis, { keyring: usableVaultKeyring() });
          for (const r of reopened) await enqueueApplicationRun(runQueue, db, r.id, r.attempt);
          if (reopened.length > 0) logger.info({ reopened: reopened.length }, "workday.follow");
        })().catch((e: unknown) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "sign-in follow failed"));
      }
      await deleteOldSiteOutcomes(db).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "site record retention failed"));
      await deleteOldXrays(db).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "form read retention failed"));
      await runDeckSweep({ db, redis, push, keyring: reportKeyring() }).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "question deck reminder failed"));
      // Before the reports go: what was sent is kept for good.
      await sweepSentRecords(db, storage, reportKeyring()).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "sent record sweep failed"));
      await deleteOldRunReports(db).catch((e) => logger.error({ err: e }, "run report retention failed"));
      await deleteOldQuestions(db).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "question bank retention failed"));
      await deleteOldFormCopies(db).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "form copy retention failed"));
      await deleteOldFailureSnapshots(db).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "failure snapshot retention failed"));
      await expirePreparedAnswers(db).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "prepared answer retention failed"));
      await purgeDiscarded(db).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "discarded form cleanup failed"));
      await sweepQuestionCrops(db, storage).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "question crop retention failed"));
      await deleteOldScreenshots(db, (key) => storage.delete(key)).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "screenshot retention failed"));
      await deleteOldRunSteps(db, (key) => storage.delete(key)).catch((e) => logger.error({ errName: e instanceof Error ? e.name : "unknown" }, "run timeline retention failed"));
      await runOutreachReconcile({
        db, outreachQueue, log: logger,
        config: { sendDelayMs: env.OUTREACH_SEND_DELAY_MS, sendingTimeoutMs: env.OUTREACH_SENDING_TIMEOUT_MS },
      }).catch((e) => logger.error({ err: e }, "outreach reconcile failed"));
    },
    { connection: createRedis(env.REDIS_URL, { blocking: true }) },
  );
  await maintQueue.upsertJobScheduler("reconcile", { every: 60_000 }, { name: "reconcile" });
  await maintQueue.upsertJobScheduler("closing-soon", { every: 15 * 60_000 }, { name: "closing-soon", opts: { removeOnComplete: true, removeOnFail: true } });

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
          if (job.name === STARTUP_DISCOVERY_JOB) {
            // Off by default: an on-demand or leftover job reads nothing either.
            if (!env.STARTUP_DISCOVERY_ENABLED) return;
            await runStartupDiscovery(
              {
                db, log: logger, now: () => new Date(), random: Math.random,
                sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
                fetch: (url, init) => fetch(url, init),
                requestBudget: env.STARTUP_REQUEST_BUDGET, jitterMs: 800, signal: stopSignal.signal,
              },
              force,
            );
            return;
          }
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
    if (env.STARTUP_DISCOVERY_ENABLED) {
      await jobSyncQueue.upsertJobScheduler("startup-discovery", { every: 24 * 60 * 60_000 }, { name: STARTUP_DISCOVERY_JOB, data: { force: false }, opts: { removeOnComplete: true, removeOnFail: true } });
    } else {
      await jobSyncQueue.removeJobScheduler("startup-discovery");
    }
  }
  jobSyncWorker?.on("failed", (job, err) => logger.error({ jobId: job?.id, err }, "job sync failed"));

  // Read by the Jobs page. Whether a key is there, never the key.
  await configureTheirStack(db, Boolean(env.THEIRSTACK_API_KEY), env.THEIRSTACK_MONTHLY_CAP);

  // Real-time feed: watchlist boards every few minutes, plus a weekly look for new companies.
  const feedQueue = env.JOB_FEED_ENABLED || env.SIMPLIFY_FEED_ENABLED || env.GITHUB_LISTS_ENABLED || env.THEIRSTACK_API_KEY ? createJobFeedQueue(createRedis(env.REDIS_URL, { blocking: true })) : null;
  const feedIntervalMs = env.JOB_FEED_INTERVAL_MIN * 60_000;
  const feedWorker = feedQueue
    ? new Worker(
        QUEUE_JOB_FEED,
        async (job) => {
          if (job.name === "discover") {
            await runFeedDiscovery({ db, log: logger, fetch: (url, init) => fetch(url, init), token: env.GITHUB_FEED_TOKEN });
            return;
          }
          if (job.name === "simplify") {
            await runSimplifyFeed({
              db, log: logger, now: () => new Date(), fetch: (url, init) => fetch(url, init), token: env.GITHUB_FEED_TOKEN,
              intervalMs: env.SIMPLIFY_FEED_INTERVAL_MIN * 60_000,
              alertScore: env.FEED_ALERT_SCORE, autoQueueScore: env.AUTO_QUEUE_SCORE,
              enqueueRun: async (id, attempt) => void (await enqueueApplicationRun(runQueue, db, id, attempt)),
              mailer, mailFrom: env.MAIL_FROM_ADDRESS, push, counter: redis,
            });
            return;
          }
          if (job.name === "github-lists") {
            await runGithubLists({
              db, log: logger, now: () => new Date(), fetch: (url, init) => fetch(url, init), token: env.GITHUB_FEED_TOKEN,
              intervalMs: GITHUB_LISTS_INTERVAL_MS,
              alertScore: env.FEED_ALERT_SCORE, autoQueueScore: env.AUTO_QUEUE_SCORE,
              enqueueRun: async (id, attempt) => void (await enqueueApplicationRun(runQueue, db, id, attempt)),
              mailer, mailFrom: env.MAIL_FROM_ADDRESS, push, counter: redis,
            });
            return;
          }
          if (job.name === "theirstack") {
            if (!env.THEIRSTACK_API_KEY) return;
            await runTheirStackFeed({
              db, log: logger, now: () => new Date(), fetch: (url, init) => fetch(url, init), key: env.THEIRSTACK_API_KEY,
              monthlyCap: env.THEIRSTACK_MONTHLY_CAP, dailyCap: env.THEIRSTACK_DAILY_CAP, intervalMs: THEIRSTACK_INTERVAL_MS,
              alertScore: env.FEED_ALERT_SCORE, autoQueueScore: env.AUTO_QUEUE_SCORE,
              enqueueRun: async (id, attempt) => void (await enqueueApplicationRun(runQueue, db, id, attempt)),
              mailer, mailFrom: env.MAIL_FROM_ADDRESS, push, counter: redis,
            });
            return;
          }
          const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
          await runJobFeed({
            db, log: logger, now: () => new Date(), sleep, random: Math.random,
            fetcher: { fetch: (url, init) => fetch(url, init), now: () => new Date() },
            intervalMs: feedIntervalMs, jitterMs: 1500, requestBudget: env.FEED_REQUEST_BUDGET,
            alertScore: env.FEED_ALERT_SCORE, autoQueueScore: env.AUTO_QUEUE_SCORE,
            enqueueRun: async (id, attempt) => void (await enqueueApplicationRun(runQueue, db, id, attempt)),
            mailer, mailFrom: env.MAIL_FROM_ADDRESS, push, counter: redis,
          });
        },
        { connection: createRedis(env.REDIS_URL, { blocking: true }), concurrency: 1, lockDuration: 10 * 60_000, maxStalledCount: 0 },
      )
    : null;
  if (feedQueue) {
    if (env.JOB_FEED_ENABLED) await feedQueue.upsertJobScheduler("job-feed", { every: feedIntervalMs }, { name: "poll", opts: { removeOnComplete: true, removeOnFail: true } });
    else await feedQueue.removeJobScheduler("job-feed");
    if (env.SIMPLIFY_FEED_ENABLED) {
      await feedQueue.upsertJobScheduler("simplify-feed", { every: env.SIMPLIFY_FEED_INTERVAL_MIN * 60_000 }, { name: "simplify", opts: { removeOnComplete: true, removeOnFail: true } });
    } else {
      await feedQueue.removeJobScheduler("simplify-feed");
    }
    if (env.GITHUB_LISTS_ENABLED) {
      await feedQueue.upsertJobScheduler("github-lists", { every: GITHUB_LISTS_INTERVAL_MS }, { name: "github-lists", opts: { removeOnComplete: true, removeOnFail: true } });
    } else {
      await feedQueue.removeJobScheduler("github-lists");
    }
    if (env.THEIRSTACK_API_KEY) {
      await feedQueue.upsertJobScheduler("theirstack-feed", { every: THEIRSTACK_INTERVAL_MS }, { name: "theirstack", opts: { removeOnComplete: true, removeOnFail: true } });
    } else {
      await feedQueue.removeJobScheduler("theirstack-feed");
    }
    if (env.JOB_FEED_ENABLED && env.FEED_DISCOVERY_ENABLED) {
      await feedQueue.upsertJobScheduler("job-feed-discovery", { every: 7 * 24 * 60 * 60_000 }, { name: "discover", opts: { removeOnComplete: true, removeOnFail: true } });
    } else {
      await feedQueue.removeJobScheduler("job-feed-discovery");
    }
  }
  feedWorker?.on("failed", (job, err) => logger.error({ jobId: job?.id, err }, "job feed failed"));

  // Overnight batch mode: releases held runs inside each user's window and writes the morning summary.
  const overnightQueue = new Queue(QUEUE_OVERNIGHT, { connection: createRedis(env.REDIS_URL, { blocking: true }) });
  const overnightWorker = new Worker(
    QUEUE_OVERNIGHT,
    async () => {
      await runOvernight({
        db, log: logger, now: () => new Date(), push, mailer, mailFrom: env.MAIL_FROM_ADDRESS,
        maxActiveRuns: env.MAX_ACTIVE_RUNS, maxRunners: env.MAX_RUNNERS,
        enqueueRun: (id, attempt) => enqueueOrWakeRun(runQueue, db, id, attempt),
      });
    },
    { connection: createRedis(env.REDIS_URL, { blocking: true }), concurrency: 1, lockDuration: 5 * 60_000, maxStalledCount: 0 },
  );
  overnightWorker.on("failed", (job, err) => logger.error({ jobId: job?.id, errName: err.name }, "overnight job failed"));
  await overnightQueue.upsertJobScheduler("overnight", { every: 2 * 60_000 }, { name: "tick", opts: { removeOnComplete: true, removeOnFail: true } });

  runWorker.on("failed", (job, err) => logger.error({ jobId: job?.id, err }, "job failed"));
  logger.info({ maxRunners: env.MAX_RUNNERS, maxActiveRuns: env.MAX_ACTIVE_RUNS, host: env.WORKER_HOST_ID }, "worker started");

  // Read by the container healthcheck (file) and by the ops service (Redis). Which keys exist, never the keys.
  const providers = { groq: Boolean(env.GROQ_API_KEY), gemini: Boolean(env.GEMINI_API_KEY), openrouter: Boolean(env.OPENROUTER_API_KEY), ollama: Boolean(env.OLLAMA_MODEL) };
  startHeartbeat(
    async () => {
      touchFile(WORKER_HEARTBEAT_FILE);
      const status: WorkerStatus = { at: Date.now(), build: env.BUILD_ID ?? "dev", providers };
      await redis.set(WORKER_STATUS_KEY, JSON.stringify(status), "EX", 3600);
    },
    WORKER_BEAT_MS,
    (e) => logger.warn({ errName: e instanceof Error ? e.name : "unknown" }, "heartbeat failed"),
  );

  let stopping = false;
  const shutdown = async (sig: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ sig }, "shutting down");
    await drain.drain();
    stopSignal.abort();
    abortAllRuns(active); // whatever the drain could not park fails as WORKER_SHUTDOWN and is torn down
    const clean = await closeWithin([runWorker.close(), maintWorker.close(), outreachWorker?.close(), jobSyncWorker?.close(), feedWorker?.close(), tailorWorker.close(), referralWorker.close(), overnightWorker.close(), xrayWorker.close()]);
    if (!clean) logger.warn("shutdown cap reached; exiting with work still in flight");
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  // A second Ctrl+C does not wait for the drain.
  process.on("SIGINT", () => (stopping ? process.exit(1) : void shutdown("SIGINT")));
  const watchDrain = createDrainWatch({ redis, bootAt, drain: () => drain.drain(), exit: () => void shutdown("drained") });
  setInterval(() => void watchDrain().catch((e: unknown) => logger.warn({ errName: e instanceof Error ? e.name : "unknown" }, "drain watch failed")), 1000);
}

main().catch((e) => {
  logger.fatal({ err: e }, "worker crashed on startup");
  process.exit(1);
});
