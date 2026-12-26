/**
 * The look-only job: one at a time, only when no real run is ready and a runner is free, capped, and always torn down.
 * It writes one form_xrays row (question wording and kinds, never a value) and nothing about the application itself.
 */
import { DelayedError, type Job } from "bullmq";
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { hasClaimableQueued } from "@/db/claimable";
import { applications } from "@/db/schema";
import { finishXray, getXray, loadXrayViews, markXrayLooking, releaseXray, rememberedQuestions, requestXray, type XrayFinding } from "@/db/xray";
import { xrayUnfinished, xrayUnread } from "@/db/xray-batch";
import { accountSite } from "../automation/generic/urls";
import { mergeRemembered, neverRead, XRAY_LOOK_TIMEOUT_MS, type XrayCode, type XrayQuestion } from "@/domain/xray";
import { buildAskBoard } from "@/domain/xray-board";
import { xrayQuestionsMessage } from "@/domain/push-messages";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { fetchGreenhouseQuestions, greenhouseRef } from "@/lib/greenhouse-questions";
import type { SendPush } from "@/lib/push";
import { xrayPayload } from "@/queue/payloads";
import type { DockerClient } from "../docker/client";
import { runnerCdpUrl, runnerHealthUrl } from "../docker/spec";
import type { WorkerEnv } from "../env";
import { loadBoardHint } from "../processors/board-hint";
import type { BrowserHandle } from "../processors/application-run";
import { claimIfFree } from "../processors/run-capacity";
import { buildLookContainerSpec, lookContainerName } from "./container";
import type { KeepForm } from "./form-copy";
import { failureClass, type LookStage } from "./failure";
import { lookAtForm, type LookResult } from "./look";

const RECHECK_MS = 15_000;
const WATCH_MS = 2000;
const PUSH_EVERY_S = 60 * 60;

export interface XrayDeps {
  db: Db;
  redis: Pick<Redis, "set" | "incr" | "decr" | "expire">;
  docker: DockerClient;
  env: Pick<WorkerEnv, "MAX_ACTIVE_RUNS" | "MAX_RUNNERS" | "WORKER_HOST_ID" | "RUNNER_IMAGE" | "RUNNER_NETWORK" | "RUNNER_SECRET_KEY" | "RUNNER_CHROMIUM_NO_SANDBOX" | "RUNNER_EGRESS_PROXY" | "RUNNER_PROXY_BYPASS">;
  seccompProfileJson: string;
  connectBrowser(cdpUrl: string, secret: string): Promise<BrowserHandle>;
  aiOn: boolean;
  keyring: EeoKeyring | null;
  dailyLimit: number;
  log: Logger;
  push?: SendPush | undefined;
  /** Wakes the application's run job. */
  wakeRun(applicationId: string, attempt: number): Promise<void>;
  draining(): boolean;
  shutdown: AbortSignal;
  now?: () => Date;
  lookTimeoutMs?: number;
  watchMs?: number;
  look?: typeof lookAtForm;
  published?: typeof fetchGreenhouseQuestions;
  /** Saves a copy of the blank form just read, for the test library (form-copy.ts). Absent = off. */
  keepForm?: KeepForm | undefined;
}

/** Sites that only ever show a sign-in first: no runner is spent on them. */
const ACCOUNT_ONLY: ReadonlySet<string> = new Set(["iCIMS", "Taleo", "SuccessFactors"]);

type Read = Pick<XrayFinding, "state" | "code" | "coverage"> & { questions: readonly XrayQuestion[] };

const unread = (state: "DONE" | "FAILED", code: XrayCode): Read => ({ state, code, coverage: "not_readable", questions: [] });

interface App {
  id: string;
  userId: string;
  url: string;
  attemptCount: number;
}

/** Adds what earlier forms asked when this read could not see everything, saves it, and lets the run know. */
async function conclude(d: XrayDeps, app: App, read: Read): Promise<void> {
  const now = d.now?.() ?? new Date();
  let { coverage, questions } = read;
  if (coverage !== "complete") {
    const remembered = await rememberedQuestions(d.db, app.userId, app.id, app.url, d.keyring).catch(() => []);
    if (coverage === "not_readable" && remembered.length > 0) coverage = "remembered";
    questions = mergeRemembered(questions, remembered);
  }
  await finishXray(d.db, app.userId, app.id, { state: read.state, code: read.code, coverage, aiOn: d.aiOn, questions }, now);
  // Codes and counts only.
  d.log.info({ applicationId: app.id, coverage, code: read.code, questions: questions.length }, "xray.read");

  const [view] = await loadXrayViews(d.db, app.userId, d.keyring, { applicationIds: [app.id] });
  if (!view || view.summary.ask === 0 || read.state === "FAILED") {
    await releaseXray(d.db, app.userId, app.id, now);
    await d.wakeRun(app.id, app.attemptCount);
    return;
  }
  await askPush(d, app.userId);
}

/** At most one an hour per user, counts only. */
async function askPush(d: XrayDeps, userId: string): Promise<void> {
  if (!d.push) return;
  try {
    const board = buildAskBoard(
      (await loadXrayViews(d.db, userId, d.keyring, { queuedWaiting: true })).map((v) => ({
        applicationId: v.applicationId, company: v.company, role: v.role, requestedAt: v.row.requestedAt, questions: v.questions,
      })),
    );
    if (board.ask.length === 0) return;
    const fresh = await d.redis.set(`applyos:xray:push:${userId}`, "1", "EX", PUSH_EVERY_S, "NX");
    if (fresh !== "OK") return;
    await d.push(userId, xrayQuestionsMessage(board.ask.length, new Set(board.ask.flatMap((q) => q.members.map((m) => m.applicationId))).size));
  } catch (e) {
    d.log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "xray.push_failed");
  }
}

const dayKey = (userId: string, now: Date) => `applyos:xray:day:${userId}:${now.toISOString().slice(0, 10)}`;

/** Takes one of today's visits. False when used up, and when it cannot be counted (fail closed). */
async function takeVisit(d: XrayDeps, userId: string): Promise<boolean> {
  try {
    const key = dayKey(userId, d.now?.() ?? new Date());
    const used = await d.redis.incr(key);
    await d.redis.expire(key, 2 * 24 * 60 * 60);
    return used <= d.dailyLimit;
  } catch {
    return false;
  }
}

async function returnVisit(d: XrayDeps, userId: string): Promise<void> {
  await d.redis.decr(dayKey(userId, d.now?.() ?? new Date())).catch(() => {});
}

/** A "Do it now" run is waiting: it takes the runner at once. */
async function fastLaneWaiting(db: Db): Promise<boolean> {
  const [row] = await db.select({ id: applications.id }).from(applications).where(and(eq(applications.status, "QUEUED"), eq(applications.fastLane, true))).limit(1);
  return row !== undefined;
}

const aborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

const quietly = (p: Promise<unknown> | undefined, ms = 5000) =>
  Promise.race([p?.catch(() => {}), new Promise((r) => setTimeout(r, ms).unref?.())]);

/** Starts the runner, reads the form, and removes the runner whatever happened. Null = no free slot. */
async function visit(d: XrayDeps, app: App): Promise<LookResult | "no_slot" | "timeout" | "yield" | "error"> {
  const { spec, secret } = buildLookContainerSpec(app.id, {
    image: d.env.RUNNER_IMAGE, network: d.env.RUNNER_NETWORK, secretKey: d.env.RUNNER_SECRET_KEY, workerHostId: d.env.WORKER_HOST_ID,
    seccompProfileJson: d.seccompProfileJson, chromiumNoSandbox: d.env.RUNNER_CHROMIUM_NO_SANDBOX,
    egressProxy: d.env.RUNNER_EGRESS_PROXY, proxyBypass: d.env.RUNNER_PROXY_BYPASS,
  });
  const ac = new AbortController();
  const stop = (why: "timeout" | "yield") => ac.abort(why);
  if (d.shutdown.aborted) return "yield";
  const onShutdown = () => stop("yield");
  d.shutdown.addEventListener("abort", onShutdown, { once: true });
  let containerId: string | undefined;
  let browser: BrowserHandle | undefined;
  let creating: Promise<string> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let watch: NodeJS.Timeout | undefined;
  let stage: LookStage = "start";
  try {
    const claimed = await claimIfFree(d, async () => {
      creating = d.docker.createAndStart(spec);
      creating.catch(() => {});
      // The cap starts with the container.
      timer = setTimeout(() => stop("timeout"), d.lookTimeoutMs ?? XRAY_LOOK_TIMEOUT_MS);
      containerId = await Promise.race([creating, aborted(ac.signal)]);
    });
    if (!claimed) return "no_slot";
    watch = setInterval(() => {
      if (d.draining()) stop("yield");
      else void fastLaneWaiting(d.db).then((yes) => (yes ? stop("yield") : undefined), () => {});
    }, d.watchMs ?? WATCH_MS);
    const cid = containerId!;
    const work = async (): Promise<LookResult> => {
      stage = "health";
      const host = (await d.docker.runnerAddress(cid, d.env.RUNNER_NETWORK)) ?? lookContainerName(app.id);
      await d.docker.waitHealthy(runnerHealthUrl(host), d.lookTimeoutMs ?? XRAY_LOOK_TIMEOUT_MS, ac.signal, async () => true);
      stage = "connect";
      const connected = d.connectBrowser(runnerCdpUrl(host), secret);
      void connected.then((b) => (ac.signal.aborted ? b.close().catch(() => {}) : undefined), () => {});
      browser = await connected;
      const page = await browser.page();
      stage = "open";
      return (d.look ?? lookAtForm)(page, app.url, { signal: ac.signal, boardHint: await loadBoardHint(d.db, app.url), tabs: browser.tabs, onStage: (s) => (stage = s) });
    };
    const read = work();
    read.catch(() => {});
    const result = await Promise.race([read, aborted(ac.signal)]);
    // After the read is safe in hand, and never able to change it.
    if (d.keepForm && browser) await quietly(browser.page().then((page) => d.keepForm!(page, app, result)));
    return result;
  } catch (e) {
    if (ac.signal.aborted) return ac.signal.reason === "yield" ? "yield" : "timeout";
    // A stage and a class only: never the message or the address.
    d.log.warn({ applicationId: app.id, stage, code: failureClass(e), errName: e instanceof Error ? e.name : "unknown" }, "xray.visit_failed");
    return "error";
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
    d.shutdown.removeEventListener("abort", onShutdown);
    await quietly(browser?.close());
    if (containerId) await quietly(d.docker.stopAndRemove(containerId).catch(() => d.docker.forceRemove(containerId!)), 15_000);
    // Aborted while it was still being made: remove it when it appears.
    else if (creating) void creating.then((late) => d.docker.forceRemove(late)).catch(() => {});
  }
}

export async function processXrayLook(job: Pick<Job, "data" | "moveToDelayed">, token: string | undefined, d: XrayDeps): Promise<void> {
  const { applicationId: id } = xrayPayload.parse(job.data);
  const [found] = await d.db
    .select({ userId: applications.userId, url: applications.jobUrl, attemptCount: applications.attemptCount, status: applications.status })
    .from(applications)
    .where(eq(applications.id, id));
  if (!found || found.status !== "QUEUED") return;
  const row = await getXray(d.db, found.userId, id);
  if (!row || row.releasedAt || (row.state !== "QUEUED" && row.state !== "LOOKING")) return;
  const app: App = { id, userId: found.userId, url: found.url, attemptCount: found.attemptCount };

  const later = async (): Promise<never> => {
    await markXrayLooking(d.db, id, "QUEUED");
    await job.moveToDelayed(Date.now() + RECHECK_MS, token);
    throw new DelayedError();
  };

  try {
    if (neverRead(app.url)) return await conclude(d, app, unread("DONE", "SITE_NOT_READ"));

    const ref = greenhouseRef(app.url, await loadBoardHint(d.db, app.url));
    if (ref) {
      await markXrayLooking(d.db, id, "LOOKING");
      const questions = await (d.published ?? fetchGreenhouseQuestions)(ref, (url, init) => fetch(url, init), d.shutdown);
      if (questions) return await conclude(d, app, { state: "DONE", code: null, coverage: "complete", questions });
    }
    const site = accountSite(app.url);
    if (site && ACCOUNT_ONLY.has(site)) return await conclude(d, app, unread("DONE", "SIGN_IN"));

    // A real run that is ready goes first.
    if (d.draining() || d.shutdown.aborted || (await hasClaimableQueued(d.db, id, d.now?.() ?? new Date()))) await later();
    if (!(await takeVisit(d, app.userId))) return await conclude(d, app, unread("DONE", "LIMIT"));
    await markXrayLooking(d.db, id, "LOOKING");
    const read = await visit(d, app);
    if (read === "no_slot" || read === "yield") {
      await returnVisit(d, app.userId);
      await later();
    }
    if (read === "timeout") return await conclude(d, app, unread("FAILED", "TIMEOUT"));
    if (read === "error") return await conclude(d, app, unread("FAILED", "ERROR"));
    const result = read as LookResult;
    await conclude(d, app, { state: "DONE", code: result.code, coverage: result.coverage, questions: result.questions });
  } catch (e) {
    if (e instanceof DelayedError) throw e;
    d.log.warn({ applicationId: id, code: failureClass(e), errName: e instanceof Error ? e.name : "unknown" }, "xray.failed");
    // Whatever went wrong, the application must not be left waiting.
    await finishXray(d.db, app.userId, id, { state: "FAILED", code: "ERROR", coverage: "not_readable", aiOn: d.aiOn, questions: [] }).catch(() => {});
    await releaseXray(d.db, app.userId, id).catch(() => {});
  }
}

/** Finds queued applications nobody has read (held for tonight, queued before a restart) and queues their reads. */
export async function sweepXrays(d: Pick<XrayDeps, "db" | "now"> & { enqueueLook(applicationId: string): Promise<void> }): Promise<void> {
  const now = d.now?.() ?? new Date();
  for (const app of await xrayUnread(d.db)) {
    if (await requestXray(d.db, app.userId, app.id, now)) await d.enqueueLook(app.id);
  }
  for (const id of await xrayUnfinished(d.db, new Date(now.getTime() - 2 * 60_000))) await d.enqueueLook(id);
}

/** Look containers left by a worker that died: nothing else will ever use them. */
export async function removeLeftoverLooks(d: { docker: Pick<DockerClient, "listManaged" | "forceRemove">; workerHost: string }): Promise<void> {
  for (const c of await d.docker.listManaged(d.workerHost)) if (c.kind === "look") await d.docker.forceRemove(c.id).catch(() => {});
}
