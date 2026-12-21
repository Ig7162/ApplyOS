import { DelayedError, type Job } from "bullmq";
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { applications, candidateProfiles } from "@/db/schema";
import { TransitionConflictError, transitionApplication, updateLiveRunnerFields, type Db } from "@/db/application-transitions";
import type { FailureCode } from "@/domain/application-transition";
import { applicationPreferencesSchema, resumeDataSchema, type ResumeData } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { applicationRunPayload } from "@/queue/payloads";
import { APP_STATUS_CHANNEL, signalsStreamKey } from "@/lib/redis";
import { deriveRunnerSecret, runnerHostName, RUNNER_WEBSOCKIFY_PORT } from "@/lib/runner-secret";
import type { WorkerEnv } from "../env";
import type { DockerClient } from "../docker/client";
import { formatRunnerDiagnostics, isContainerGone, toSingleLineReason } from "../docker/diagnostics";
import { buildRunnerContainerSpec, runnerCdpUrl, runnerHealthUrl } from "../docker/spec";
import type { AutomationLog, FileUpload, FormFiller, PageLike } from "../automation/types";
import { parseSignalEntries, waitForHuman } from "../wait-for-human";

export interface BrowserHandle {
  page(): Promise<PageLike>;
  /** Disconnects from CDP only; the container is torn down separately. */
  close(): Promise<void>;
}

export interface RunDeps {
  db: Db;
  redis: Redis;
  /** Creates a dedicated connection for blocking stream reads. Caller-owned: we quit() it when done. */
  createBlockingRedis(): Redis;
  docker: DockerClient;
  env: WorkerEnv;
  seccompProfileJson: string;
  filler: FormFiller;
  /** Loads the stored resume for upload. Null when there is none or it cannot be read; never fails the run. */
  loadResume(key: string): Promise<FileUpload | null>;
  connectBrowser(cdpUrl: string, secret: string): Promise<BrowserHandle>;
  log: Logger;
  /** Aborted on SIGTERM so in-flight runs fail as WORKER_SHUTDOWN. */
  active: Map<string, AbortController>;
}

class RunAbort extends Error {
  constructor(readonly code: FailureCode, message: string) {
    super(message);
  }
}

const HEARTBEAT_TTL_S = 30;
export const heartbeatKey = (id: string) => `applyos:run:${id}:heartbeat`;

/** RUN_TIMEOUT budget that only ticks while RUNNING (paused while a human is acting). */
class RunClock {
  private remaining: number;
  private timer?: NodeJS.Timeout;
  private startedAt = 0;
  constructor(totalMs: number, private onExpire: () => void) {
    this.remaining = totalMs;
  }
  start() {
    this.startedAt = Date.now();
    this.timer = setTimeout(this.onExpire, Math.max(this.remaining, 0));
  }
  pause() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.remaining -= Date.now() - this.startedAt;
  }
}

/** Docker's embedded DNS is flaky from the worker, so prefer the container IP; the hostname is only a fallback. */
async function resolveRunnerHost(docker: DockerClient, cid: string, network: string, fallback: string, signal: AbortSignal): Promise<string> {
  const deadline = Date.now() + 5000;
  for (;;) {
    signal.throwIfAborted();
    const ip = await docker.runnerAddress(cid, network);
    if (ip) return ip;
    if (Date.now() >= deadline) return fallback;
    await new Promise((r) => setTimeout(r, 250));
  }
}

export async function processApplicationRun(job: Job, token: string | undefined, d: RunDeps): Promise<void> {
  const payload = applicationRunPayload.parse(job.data);
  const { applicationId: id, attempt } = payload;
  const log = d.log.child({ applicationId: id, attempt });

  const [app] = await d.db
    .select({
      status: applications.status, attemptCount: applications.attemptCount, jobUrl: applications.jobUrl,
      candidateProfileId: applications.candidateProfileId,
    })
    .from(applications)
    .where(eq(applications.id, id));
  if (!app || app.status !== "QUEUED" || app.attemptCount !== attempt) {
    log.info({ status: app?.status }, "stale job; skipping");
    return;
  }

  // Capacity: leave the job queued and look again shortly.
  const running = (await d.docker.listManaged(d.env.WORKER_HOST_ID)).filter((c) => c.state === "running");
  if (running.length >= d.env.MAX_RUNNERS) {
    await job.moveToDelayed(Date.now() + 15_000, token);
    throw new DelayedError();
  }

  const publish = (a: { id: string; status: string; attemptCount: number }) =>
    void d.redis.publish(APP_STATUS_CHANNEL, JSON.stringify({ id: a.id, status: a.status, attempt: a.attemptCount }));
  const beat = () => d.redis.set(heartbeatKey(id), "1", "EX", HEARTBEAT_TTL_S);
  await beat();
  const heartbeat = setInterval(() => void beat().catch(() => {}), 10_000);

  try {
    await transitionApplication(d.db, {
      id, from: "QUEUED", to: "RUNNING", actor: "WORKER", expectedAttempt: attempt, onCommitted: publish,
    });
  } catch (e) {
    clearInterval(heartbeat);
    await d.redis.del(heartbeatKey(id));
    if (e instanceof TransitionConflictError) {
      log.info("lost the claim (cancelled or already claimed)");
      return;
    }
    throw e;
  }

  const ac = new AbortController();
  d.active.set(id, ac);
  const abortWith = (code: FailureCode, msg: string) => ac.abort(new RunAbort(code, msg));
  const clock = new RunClock(d.env.RUN_TIMEOUT_MS, () => abortWith("RUN_TIMEOUT", "Run exceeded its time budget"));
  const blocking = d.createBlockingRedis();
  const key = signalsStreamKey(id);

  const readSignals = async (lastId: string, blockMs: number) => {
    const res = (await blocking.xread("BLOCK", blockMs, "STREAMS", key, lastId)) as Array<[string, Array<[string, string[]]>]> | null;
    if (!res) return { signals: [], lastId };
    const parsed = parseSignalEntries(res[0][1]);
    return { signals: parsed.signals, lastId: parsed.lastId ?? lastId };
  };
  const streamTip = async () => {
    const last = (await d.redis.xrevrange(key, "+", "-", "COUNT", 1)) as Array<[string, string[]]>;
    return last[0]?.[0] ?? "0-0";
  };

  // Background CANCEL watcher, active only while RUNNING.
  let watcherStop: (() => void) | undefined;
  const startCancelWatcher = async () => {
    let stopped = false;
    let cursor = await streamTip();
    watcherStop = () => { stopped = true; };
    void (async () => {
      while (!stopped && !ac.signal.aborted) {
        try {
          const r = await readSignals(cursor, 2000);
          cursor = r.lastId;
          if (r.signals.some((s) => s.kind === "CANCEL" && s.attempt === attempt)) {
            abortWith("CANCELLED", "Cancelled by user");
          }
        } catch {
          if (stopped) return;
          await new Promise((res) => setTimeout(res, 1000));
        }
      }
    })();
  };
  const stopCancelWatcher = () => watcherStop?.();

  let current: "RUNNING" | "AWAITING_HUMAN" = "RUNNING";
  let containerId: string | undefined;
  let runnerHost = runnerHostName(id);
  let browser: BrowserHandle | undefined;
  let outcome: { to: "SUBMITTED" } | { to: "FAILED"; code: FailureCode; reason: string } = {
    to: "FAILED", code: "AUTOMATION_ERROR", reason: "Automation ended without a result",
  };

  try {
    const secret = deriveRunnerSecret(d.env.RUNNER_SECRET_KEY, id, attempt);
    const spec = buildRunnerContainerSpec({
      applicationId: id, attempt,
      cfg: {
        image: d.env.RUNNER_IMAGE, network: d.env.RUNNER_NETWORK, secretKey: d.env.RUNNER_SECRET_KEY,
        workerHostId: d.env.WORKER_HOST_ID, seccompProfileJson: d.seccompProfileJson,
        maxLifetimeMs: d.env.RUNNER_MAX_LIFETIME_MS, chromiumNoSandbox: d.env.RUNNER_CHROMIUM_NO_SANDBOX,
        egressProxy: d.env.RUNNER_EGRESS_PROXY, proxyBypass: d.env.RUNNER_PROXY_BYPASS,
      },
    });

    // Container start is the only thing we retry automatically (never the form submission).
    let lastErr: unknown;
    for (let i = 1; i <= 3 && !containerId; i++) {
      try {
        const cid = await d.docker.createAndStart(spec);
        containerId = cid;
        const isAlive = async () => !isContainerGone((await d.docker.inspectRunner(cid)).status);
        runnerHost = await resolveRunnerHost(d.docker, cid, d.env.RUNNER_NETWORK, runnerHostName(id), ac.signal);
        await d.docker.waitHealthy(runnerHealthUrl(runnerHost), d.env.RUNNER_HEALTH_TIMEOUT_MS, ac.signal, isAlive);
      } catch (e) {
        lastErr = e;
        if (containerId) {
          // Read state and logs BEFORE removal: afterwards the exit code and output are gone. inspectRunner never throws.
          if (!ac.signal.aborted) {
            const diag = formatRunnerDiagnostics(await d.docker.inspectRunner(containerId));
            lastErr = new Error(`${e instanceof Error ? e.message : String(e)}; ${diag}`, { cause: e });
          }
          await d.docker.stopAndRemove(containerId).catch((removeErr) => log.warn({ err: removeErr }, "could not remove runner after failed start"));
        }
        containerId = undefined;
        ac.signal.throwIfAborted();
        await new Promise((r) => setTimeout(r, 1000 * i));
      }
    }
    if (!containerId) throw new RunAbort("CONTAINER_START_FAILED", toSingleLineReason(`Could not start runner: ${String(lastErr)}`));

    await updateLiveRunnerFields(d.db, id, attempt, {
      containerId, runnerHost: runnerHostName(id), vncWsPort: RUNNER_WEBSOCKIFY_PORT,
    });

    browser = await d.connectBrowser(runnerCdpUrl(runnerHost), secret);
    const page = await browser.page();

    // Scoped by the application's owner: the profile must belong to the same user as the application.
    const [prof] = await d.db
      .select({
        resumeData: candidateProfiles.resumeData,
        preferences: candidateProfiles.preferences,
        baseResumeKey: candidateProfiles.baseResumeKey,
      })
      .from(applications)
      .innerJoin(
        candidateProfiles,
        and(eq(candidateProfiles.id, applications.candidateProfileId), eq(candidateProfiles.userId, applications.userId)),
      )
      .where(eq(applications.id, id));
    if (!prof) throw new RunAbort("AUTOMATION_ERROR", "Candidate profile not found for this application");
    const basics = resumeDataSchema.shape.basics.parse(prof.resumeData.basics);
    const fullResume = resumeDataSchema.safeParse(prof.resumeData);
    const resume: ResumeData = fullResume.success
      ? fullResume.data
      : { schemaVersion: 1, basics, work: [], education: [], skills: [], certifications: [], projects: [] };
    if (!fullResume.success) log.warn("stored resume failed full validation; answering from basics only");
    const prefsParsed = applicationPreferencesSchema.safeParse(prof.preferences);
    if (!prefsParsed.success) log.warn("stored preferences failed validation; ignoring them");
    const answers = buildCandidateAnswers(resume, prefsParsed.success ? prefsParsed.data : {});

    let resumeFile: FileUpload | null = null;
    if (prof.baseResumeKey) {
      try {
        resumeFile = await d.loadResume(prof.baseResumeKey);
      } catch (e) {
        log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not load the stored resume; continuing without it");
      }
    }
    const autoLog: AutomationLog = (event, data) => log.info({ event, ...data }, "automation");

    clock.start();
    await startCancelWatcher();

    for await (const step of d.filler.run({
      page, jobUrl: app.jobUrl, signal: ac.signal, log: autoLog,
      profile: { fullName: basics.fullName, email: basics.email, answers, resume: resumeFile },
    })) {
      ac.signal.throwIfAborted();
      if (step.kind === "CONTINUE") continue;
      if (step.kind === "SUBMITTED") {
        outcome = { to: "SUBMITTED" };
        break;
      }

      // NEEDS_HUMAN: stop all input, only observe.
      stopCancelWatcher();
      clock.pause();
      const startId = await streamTip();
      await transitionApplication(d.db, {
        id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: step.reason, expectedAttempt: attempt, onCommitted: publish,
      });
      current = "AWAITING_HUMAN";

      const res = await waitForHuman({
        readSignals, isResolved: step.isResolved, page, attempt, timeoutMs: d.env.HUMAN_WAIT_TIMEOUT_MS,
        signal: ac.signal, startId,
      });
      if (res === "CANCEL") throw new RunAbort("CANCELLED", "Cancelled by user");
      if (res === "TIMEOUT") throw new RunAbort("HUMAN_TIMEOUT", "Timed out waiting for a human");
      if (res === "ABORTED") ac.signal.throwIfAborted();

      await transitionApplication(d.db, {
        id, from: "AWAITING_HUMAN", to: "RUNNING", actor: "WORKER", expectedAttempt: attempt, onCommitted: publish,
        metadata: { resumedBy: res },
      });
      current = "RUNNING";
      clock.start();
      await startCancelWatcher();
    }
  } catch (e) {
    const reason = ac.signal.aborted ? ac.signal.reason : e;
    if (reason instanceof RunAbort) outcome = { to: "FAILED", code: reason.code, reason: reason.message };
    else outcome = { to: "FAILED", code: "AUTOMATION_ERROR", reason: reason instanceof Error ? reason.message : String(reason) };
    log.warn({ code: (outcome as { code?: string }).code }, "run failed");
  } finally {
    stopCancelWatcher();
    clock.pause();
    try {
      if (outcome.to === "SUBMITTED") {
        await transitionApplication(d.db, { id, from: current, to: "SUBMITTED", actor: "WORKER", expectedAttempt: attempt, onCommitted: publish });
      } else {
        await transitionApplication(d.db, {
          id, from: current, to: "FAILED", actor: ac.signal.reason instanceof RunAbort && ac.signal.reason.code === "CANCELLED" ? "USER" : "WORKER",
          failureCode: outcome.code, failureReason: outcome.reason, expectedAttempt: attempt, onCommitted: publish,
        });
      }
    } catch (e) {
      log.error({ err: e }, "could not record final status; reconciler will clean up");
    }
    await browser?.close().catch(() => {});
    if (containerId) await d.docker.stopAndRemove(containerId).catch((e) => log.error({ err: e }, "container teardown failed"));
    clearInterval(heartbeat);
    await d.redis.del(heartbeatKey(id)).catch(() => {});
    blocking.disconnect();
    d.active.delete(id);
  }
}

/** Called on SIGTERM/SIGINT: abort every active run so it fails as WORKER_SHUTDOWN and tears down. */
export function abortAllRuns(active: Map<string, AbortController>) {
  for (const ac of active.values()) ac.abort(new RunAbort("WORKER_SHUTDOWN", "Worker is shutting down"));
}
