import { isSecurityCodeLabel, SECURITY_CODE_KEY, SECURITY_CODE_MESSAGE } from "@/domain/security-code";
import { securityCodeShowing } from "../automation/security-code";
import { isNoticeGate, PRIVACY_GATE_MESSAGE, SITE_BLOCKED_MESSAGE } from "@/domain/block-page";
import { DelayedError, type Job } from "bullmq";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { applicationEvents, applications, candidateProfiles, preparedApplications } from "@/db/schema";
import { saveFailureSnapshot } from "@/db/failure-snapshots";
import { saveFormCopy } from "@/db/form-copies";
import { listLearnedAnswers, markLearnedAnswerUsed } from "@/db/learned-answers";
import { listCorrections } from "@/db/corrections";
import { heldForReadiness, recordSiteOutcome } from "@/db/site-readiness";
import { classifyAttempt, HOLD_RECHECK_MS } from "@/domain/site-readiness";
import { CORRECTION_ID_PREFIX, correctionForRun } from "@/domain/corrections";
import { withAttachedFile, withReceipt } from "@/domain/answer-source";
import { resumeFileName } from "@/domain/resume-file-name";
import { createFailureCapture } from "../automation/failure-snapshot";
import { createFailedForms } from "../automation/form-copy-failed";
import { knownValues } from "@/domain/failure-snapshot-known";
import { isAnswered } from "@/domain/inline-fix";
import { loadForecasts } from "@/db/question-forecast";
import { getAutoSubmitAttempt, getAutoSubmitSettings, recordSubmitOutcome } from "@/db/submissions";
import { recordSent } from "@/db/sent-records";
import { resumeForJob } from "@/db/base-resumes";
import { getVacation } from "@/db/vacation";
import { resumeText } from "@/lib/resume-text";
import { estimateByUrl, failAsClosed, NO_HISTORY } from "@/db/closing-soon";
import { fastLaneAhead } from "@/db/fast-lane";
import { hasDueLook, heldGroups, recordCanaryResult, similarity, takeCanaryTurn } from "@/db/xray-batch";
import { batchBonusMs, canaryResultAtEnd, canaryResultAtHandoff, hostFamily, type CanaryResult } from "@/domain/batch-runs";
import { securityCodeMessage, groupHeldMessage } from "@/domain/push-messages";
import { xrayHold } from "../xray/gate";
import { failsAsClosed } from "@/domain/closing-soon";
import { FAST_LANE_RECHECK_MS } from "@/domain/fast-lane";
import { LOOK_YIELD_RECHECK_MS, type LookTurns } from "@/domain/look-turns";
import { CAN_SUBMIT_KEY, SUBMIT_BUTTON_KEY } from "@/domain/submit-now";
import { loadBoardHint } from "./board-hint";
import { submitForUser } from "./submit-now";
import { announcePrepared, getHoldSettings, loadPrepared, savePrepared, type PriorPrepared } from "@/db/prepared";
import { takeConsentGrant } from "@/db/consent-grants";
import { maybeReturn, recordWaiting, recoveryDelayMs } from "@/db/returns";
import { savePreparedConsent, savePreparedFix } from "@/db/inline-fix";
import { shouldPark } from "@/domain/hold-policy";
import { KEPT_NOTE, MAYBE_PRESSED_NOTE, RECOVERABLE, recoveryNote } from "@/domain/recovery";
import { CONSENT_VALUE, consentTick } from "@/domain/ask-flow";
import { getOvernightSettings, overnightHoldDelay } from "@/db/overnight";
import { parksAtHandoff } from "@/domain/overnight";
import { decideDrain, PAUSED_FOR_UPDATE_NOTE } from "@/domain/drain-plan";
import type { DrainController } from "../drain";
import { approvedNeedsReading, getApprovedTailoredId, getResumeFacts, getTailoringState } from "@/db/tailored-resumes";
import { loadEeoKeyring } from "@/lib/eeo-crypto";
import { usableVaultKeyring, type VaultKeyring } from "@/lib/workday-crypto";
import { stillAllowed } from "@/domain/replay";
import { createPreparedCapture, demoteRuleCopies, findPrepared, neededLabels, PREPARED_ID_PREFIX, relabelReplayed, type PreparedHit, type PreparedOrigin, type PreparedWas, type PreparedWrote } from "@/domain/prepared";
import { mappedValues } from "@/domain/profile-save";
import { reportLabelKey, type RecheckField } from "@/domain/fill-recheck";
import type { HumanReason } from "@/domain/application-transition";
import type { ObjectStorage } from "@/lib/storage";
import { autoSubmit, checkSubmitButton, showsErrors, userSubmit } from "../automation/auto-submit";
import { HandoffCapError } from "../automation/form-not-found";
import { NOT_SUBMITTED } from "@/lib/live-controls";
import { TransitionConflictError, transitionApplication, updateLiveRunnerFields, type Db } from "@/db/application-transitions";
import { FAILURE_CODES, PREPARED_MESSAGE, type FailureCode } from "@/domain/application-transition";
import { isLive } from "@/domain/application-status";
import { applicationPreferencesSchema, commonAnswersSchema, resumeDataSchema, type ResumeData } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { getAppliedCompanyKeys, getJobOrigin, getJobOutsideUS } from "@/db/screening-facts";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { finishAccountMessage, finishWorkdayMessage, needsYouMessage, preparedMessage, readyMessage, refilledMessage, submittedMessage, uncheckedMessage, type PushMessage } from "@/domain/push-messages";
import type { SendPush } from "@/lib/push";
import type { AiRuntime } from "../ai/session";
import type { RunTailoring } from "./resume-tailor";
import { eeoForFill } from "./eeo-for-fill";
import { pushDeck } from "./deck-push";
import { createReportBuffer } from "./report-buffer";
import { createRunRecorder } from "./run-recorder";
import { createQuestionRecorder } from "./question-recorder";
import { loadSetupInput } from "@/db/setup-answers";
import { recordClearanceAsk } from "@/db/posting-warnings";
import { asksActiveClearance, requiredEducation } from "@/domain/posting-requirements";
import { tallyEntries } from "@/domain/run-timeline";
import { swapResume } from "./resume-swap";
import { fillFieldForUser } from "./field-fix";
import { captureQuestionCrops } from "./question-crops";
import { captureProofPicture } from "../automation/proof-picture";
import { deleteProof, saveProof } from "@/db/form-proofs";
import { isProven, proofDetail, uncheckedProof, UNCHECKED_DETAIL, type ProofResult } from "@/domain/proof";
import { MAX_PROOF_PICTURES, newProofKey } from "@/lib/storage";
import { answerableHere } from "@/domain/ask-flow";
import { focusFieldForUser } from "./field-focus";
import { setCoverLetterForUser } from "./cover-letter-set";
import type { RunCoverLetters } from "./cover-letter";
import { createWorkdayVault } from "./workday-vault";
import { createSiteVault } from "@/db/site-accounts";
import { watchInbox, type InboxWatch, type RunMail, gaveUpWords, SKIP_WORDS } from "./mail-verification";
import { compareWithSeen, furthestEarlierEntries, getRunReport } from "@/db/run-reports";
import type { FillReportEntry } from "@/domain/fill-report";
import { CODE_WALL_NOTE, isCodeWall, MAIL_WORDS } from "@/domain/verification-mail";
import { isWorkdayFinishDetail } from "@/domain/workday-account";
import { takePendingChoice } from "@/lib/workday-pending-choice";
import { capacityRecheckMs, claimIfFree, hasFreeSlot } from "./run-capacity";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { sendRunSignal } from "@/queue/enqueue";
import { applicationRunPayload } from "@/queue/payloads";
import { classifyRunFailure, networkFailureMessage } from "@/domain/run-failure";
import { APP_STATUS_CHANNEL, cancelRequestKey, controlInputKey, heartbeatKey, signalsStreamKey, viewerKey } from "@/lib/redis";
import { untilAborted, withTimeout } from "../abort";
import { deriveRunnerSecret, runnerHostName, RUNNER_WEBSOCKIFY_PORT } from "@/lib/runner-secret";
import type { WorkerEnv } from "../env";
import type { DockerClient } from "../docker/client";
import { formatRunnerDiagnostics, isContainerGone, toSingleLineReason } from "../docker/diagnostics";
import { createStartStopwatch } from "../docker/start-timing";
import { needsEgressPreflight, preflightEgress, type PreflightResult } from "../docker/egress-preflight";
import { buildRunnerContainerSpec, runnerCdpUrl, runnerHealthUrl } from "../docker/spec";
import type { AutomationLog, FailedField, FileUpload, FillerContext, FormFiller, PageLike } from "../automation/types";
import { parseSignalEntries, waitForHuman } from "../wait-for-human";
import type { RunSignal } from "@/queue/signals";

export interface BrowserHandle {
  page(): Promise<PageLike>;
  /** Set once `page()` resolved. `page()` then always speaks to the current tab. */
  tabs?: import("../automation/tabs").Tabs | undefined;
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
  /** Null/absent = no AI provider configured: fields the rules cannot answer go to the human. */
  ai?: AiRuntime | null;
  /** Loads the stored resume for upload. Null when there is none or it cannot be read; never fails the run. */
  loadResume(key: string): Promise<FileUpload | null>;
  connectBrowser(cdpUrl: string, secret: string): Promise<BrowserHandle>;
  log: Logger;
  /** Resume tailoring. Absent = always the stored resume. A failure here never fails the run. */
  tailoring?: RunTailoring;
  /** Cover letters. Absent = cover letter fields are treated like any other. */
  coverLetters?: RunCoverLetters;
  /** The verification inbox (mail-verification.ts). Absent, off or not connected = codes and links are the user's. */
  mail?: RunMail;
  /** Checks the egress proxy can tunnel to `host` before a runner is created. Defaults to a real TCP/CONNECT probe. */
  preflight?: (host: string) => Promise<PreflightResult>;
  /** The EEO key ring (default: EEO_ENCRYPTION_KEY from the environment). Tests inject their own. */
  eeoKeyring?: () => EeoKeyring | null;
  /** The Workday vault key ring (default: VAULT_ENCRYPTION_KEY from the environment). Null = no accounts are used or made. */
  vaultKeyring?: () => VaultKeyring | null;
  /** Where submission screenshots go. Absent = nothing is ever submitted automatically. */
  storage?: ObjectStorage;
  /** How long an automatic submission waits for the site's confirmation (default 30s). */
  confirmTimeoutMs?: number;
  /** Runs being driven by this process, so shutdown can stop what the drain did not. */
  active: Map<string, AbortController>;
  recheckIntervalMs?: number;
  /** How long one "second" of the hold policy lasts (tests shorten it). */
  holdSecondMs?: number;
  /** Phone notifications (lib/push.ts). Absent = none. Never awaited: a run must not wait on a push service. */
  push?: SendPush;
  /** The clock for the overnight hold (tests inject one). */
  now?: () => Date;
  /** Aborted once shutdown starts, to catch a run claimed after abortAllRuns() already ran. */
  shutdown?: AbortSignal;
  /** Set when the worker may be restarted under its runs (drain.ts): they are parked or queued again, not lost. */
  drain?: DrainController;
  /** Forms are read ahead (worker/xray): a new run waits briefly for the answers. Absent = no waiting. */
  xray?: { keyring: EeoKeyring | null; enqueueLook(applicationId: string): Promise<void> };
  /** How long a "Submit" tap waits for the user's own input to settle (tests shorten it). */
  quietWaitMs?: number;
  /** Only forms it can finish: how each attempt ends is kept, and a new job on a failing site is held. */
  readiness?: boolean;
  /** Similar runs go back to back, and the first of a group is a test (domain/batch-runs.ts). */
  batch?: boolean;
  /** Shared with the form reader: a read that has waited takes the next free runner (domain/look-turns.ts). */
  turns?: LookTurns | undefined;
}

class RunAbort extends Error {
  /** `final`: starting again could not end differently. */
  constructor(readonly code: FailureCode, message: string, readonly final = false) {
    super(message);
  }
}

/** How soon the restarted worker picks up a run that was queued again for it. */
const RESTART_REQUEUE_DELAY_MS = 5000;
/** Transient failures re-queue the run this many times (so 5 tries in all), with exponential backoff from 15 s. */
export const MAX_AUTO_RETRIES = 4;
export const RETRY_BASE_DELAY_MS = 15_000;
export const retryDelayMs = (autoRetries: number) => RETRY_BASE_DELAY_MS * 2 ** autoRetries;

/** Thrown before a runner exists when the egress path is down: BullMQ retries the job with backoff, status stays QUEUED. */
export class EgressUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EgressUnavailableError";
  }
}

const HEARTBEAT_TTL_S = 30;
export { heartbeatKey };
/** Cap on each teardown call, so a dead browser or Docker API cannot keep a run alive. */
const TEARDOWN_TIMEOUT_MS = 5000;
/** How often the watcher looks for CANCEL (blocking read) and for a status change made elsewhere. */
const WATCH_INTERVAL_MS = 1000;
/** How often the form is re-read while a human works on it, and the longest one read may take. */
const RECHECK_INTERVAL_MS = 2000;
const RECHECK_TIMEOUT_MS = 2000;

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

const lastBatchKey = "applyos:batch:last";

/** How much sooner to look again when this run is like the one claimed last. 0 on any doubt. */
async function batchBonus(d: Pick<RunDeps, "db" | "redis">, app: { id: string; userId: string; url: string }): Promise<number> {
  try {
    const last = await d.redis.get(lastBatchKey);
    if (!last || last === app.id) return 0;
    const like = await similarity(d.db, app.userId, app, last);
    return like ? batchBonusMs(like) : 0;
  } catch {
    return 0;
  }
}

/** Any failure answers "no": the check can never lose or block a run. */
async function isNotReady(d: Pick<RunDeps, "db" | "now">, userId: string, id: string, log: Logger): Promise<boolean> {
  try {
    return (await heldForReadiness(d.db, userId, { ids: [id], now: d.now?.() ?? new Date() })).has(id);
  } catch (e) {
    log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "readiness.check_failed");
    return false;
  }
}

const VACATION_RECHECK_MS = 5 * 60_000;

export async function processApplicationRun(job: Job, token: string | undefined, d: RunDeps): Promise<void> {
  const payload = applicationRunPayload.parse(job.data);
  const { applicationId: id, attempt, autoRetries } = payload;
  const log = d.log.child({ applicationId: id, attempt });

  const [app] = await d.db
    .select({
      status: applications.status, attemptCount: applications.attemptCount, jobUrl: applications.jobUrl,
      candidateProfileId: applications.candidateProfileId,
      userId: applications.userId, company: applications.company, role: applications.role,
      overnightHold: applications.overnightHold, overnightNight: applications.overnightNight, fastLane: applications.fastLane,
      url: applications.jobUrlNormalized, startedAt: applications.startedAt, atsProvider: applications.atsProvider,
      autoReturn: applications.autoReturn,
      approvedAt: applications.approvedAt,
    })
    .from(applications)
    .where(eq(applications.id, id));
  if (!app || app.status !== "QUEUED" || app.attemptCount !== attempt) {
    log.info({ status: app?.status }, "stale job; skipping");
    return;
  }

  // On vacation: nothing runs and nothing is failed. The job looks again shortly, so it starts when the user is back.
  if ((await getVacation(d.db, app.userId, d.now?.() ?? new Date())).on) {
    await job.moveToDelayed(Date.now() + VACATION_RECHECK_MS, token);
    throw new DelayedError();
  }

  // A posting that closed a day or more ago is not started on its own; the user can still retry.
  const claimAt = d.now?.() ?? new Date();
  const estimate = (await estimateByUrl(d.db, [app.url], claimAt, NO_HISTORY)).get(app.url) ?? null;
  if (failsAsClosed({ ...app, attemptCount: attempt }, estimate, claimAt)) {
    if (await failAsClosed(d.db, id)) log.info("posting closed before the run started");
    return;
  }

  /** Stood aside for a form read that is due (domain/look-turns.ts): look again soon. */
  let stoodAside = false;
  // Capacity: the application stays QUEUED and the job looks again shortly (checked again, atomically, at the claim).
  const waitForSlot = async (): Promise<never> => {
    const delay = app.fastLane ? FAST_LANE_RECHECK_MS : stoodAside ? LOOK_YIELD_RECHECK_MS : capacityRecheckMs(job.priority) - (d.batch ? await batchBonus(d, { id, userId: app.userId, url: app.jobUrl }) : 0);
    await job.moveToDelayed(Date.now() + delay, token);
    throw new DelayedError();
  };
  // Restarting: nothing new is started. The next worker takes it.
  if (d.drain?.draining()) await waitForSlot();
  // Queued for tonight: only inside the user's window, once the overnight scheduler released it for this night.
  if (app.overnightHold) {
    const now = d.now?.() ?? new Date();
    const delay = await overnightHoldDelay(d.db, app.userId, app.overnightNight, now);
    if (delay !== null) {
      await job.moveToDelayed(Date.now() + delay, token);
      throw new DelayedError();
    }
  }
  // A site that keeps ending unfinished: the job stays queued and looks again later (domain/site-readiness.ts). Before
  // the form read's wait, so nothing is asked about a job that will not start.
  if (d.readiness && (await isNotReady(d, app.userId, id, log))) {
    await job.moveToDelayed(Date.now() + HOLD_RECHECK_MS, token);
    throw new DelayedError();
  }
  // Its form is being read ahead, or the answers are being waited for (never for long, and never on a failure).
  if (d.xray) {
    const hold = await xrayHold({ db: d.db, log, ...d.xray }, { ...app, id, url: app.jobUrl }, d.now?.() ?? new Date());
    if (hold !== null) {
      await job.moveToDelayed(Date.now() + hold, token);
      throw new DelayedError();
    }
  }
  // A group of similar applications: one goes first, and the rest wait if it goes wrong.
  const testTurn = d.batch && !app.fastLane ? { userId: app.userId, applicationId: id, url: app.jobUrl } : null;
  const turnBlocked = async (record: boolean): Promise<boolean> => {
    if (!testTurn) return false;
    const turn = await takeCanaryTurn(d.db, testTurn, d.now?.() ?? new Date(), record).catch(() => "go" as const);
    return turn === "wait" || turn === "held";
  };
  if (await turnBlocked(false)) await waitForSlot();
  // A run the user is waiting on takes the next free runner first. A run already going is never interrupted.
  const self = { id, fastLane: app.fastLane };
  if (await fastLaneAhead(d.db, self, d.now?.() ?? new Date())) await waitForSlot();
  if (!(await hasFreeSlot(d))) {
    d.turns?.full();
    await waitForSlot();
  }

  const notify = (message: PushMessage) => void d.push?.(app.userId, message).catch(() => log.warn("push notification failed"));
  const pushRef = { applicationId: id, company: app.company, role: app.role };
  /** The question deck speaks for this application's questions, unless the user is looking at it right now. */
  const deckTells = async (): Promise<boolean> => {
    if (!d.push) return false;
    try {
      if ((await d.redis.get(viewerKey(id))) !== null) return false;
      return await pushDeck({ db: d.db, redis: d.redis, push: d.push, keyring: readKeyring(), userId: app.userId, applicationId: id });
    } catch {
      log.warn("question deck push failed");
      return false;
    }
  };

  const publish = (a: { id: string; status: string; attemptCount: number }) =>
    void d.redis.publish(APP_STATUS_CHANNEL, JSON.stringify({ id: a.id, status: a.status, attempt: a.attemptCount }));

  // Preflight: no runner is created (and the application is NOT failed) while the egress path is down. The job is
  // retried by BullMQ with exponential backoff; only when those tries run out is the application marked failed.
  const probeHost = needsEgressPreflight(app.jobUrl, d.env.RUNNER_EGRESS_PROXY, d.env.RUNNER_PROXY_BYPASS);
  if (probeHost && d.env.RUNNER_EGRESS_PROXY) {
    const proxyUrl = d.env.RUNNER_EGRESS_PROXY;
    const probe = await (d.preflight ?? ((host: string) => preflightEgress({ proxyUrl, host, timeoutMs: 5000 })))(probeHost);
    if (!probe.ok) {
      const maxTries = job.opts?.attempts ?? 1;
      const tries = (job.attemptsMade ?? 0) + 1;
      if (tries < maxTries) {
        log.warn({ tries, maxTries, reason: probe.reason }, "egress preflight failed; run stays queued and will be retried");
        throw new EgressUnavailableError(probe.reason);
      }
      log.warn({ tries, reason: probe.reason }, "egress preflight failed on the last try");
      try {
        await transitionApplication(d.db, {
          id, from: "QUEUED", to: "FAILED", actor: "WORKER", expectedAttempt: attempt, onCommitted: publish,
          failureCode: "NETWORK_ERROR", failureReason: `${networkFailureMessage(tries)} Last error: ${probe.reason}.`,
        });
      } catch (e) {
        if (!(e instanceof TransitionConflictError)) throw e; // cancelled meanwhile: nothing to do
      }
      return;
    }
  }
  const beat = () => d.redis.set(heartbeatKey(id), "1", "EX", HEARTBEAT_TTL_S);
  await beat();
  const heartbeat = setInterval(() => void beat().catch(() => {}), 10_000);

  let claimed: boolean;
  let blocked = false;
  const mayGo = async (spare: number): Promise<boolean> => {
    const turns = d.turns;
    if (!turns || app.fastLane || spare > 1) return true;
    const now = d.now?.() ?? new Date();
    stoodAside = turns.runShouldWait(await hasDueLook(d.db, now), now);
    return !stoodAside;
  };
  try {
    claimed = await claimIfFree(d, async () => {
      // Recorded as the test only now, with a slot in hand.
      blocked = await turnBlocked(true);
      if (blocked) return;
      await transitionApplication(d.db, { id, from: "QUEUED", to: "RUNNING", actor: "WORKER", expectedAttempt: attempt, onCommitted: publish });
      if (!app.fastLane) d.turns?.runClaimed();
    }, mayGo, () => d.turns?.full());
  } catch (e) {
    clearInterval(heartbeat);
    await d.redis.del(heartbeatKey(id));
    if (e instanceof TransitionConflictError) {
      log.info("lost the claim (cancelled or already claimed)");
      return;
    }
    throw e;
  }
  if (!claimed || blocked) {
    // Another job took the last slot during the preflight.
    clearInterval(heartbeat);
    await d.redis.del(heartbeatKey(id));
    await waitForSlot();
  }

  if (d.batch) await d.redis.set(lastBatchKey, id, "EX", 30 * 60).catch(() => {});
  /** What this run showed about the filler, when it is its group's test. */
  let judged = false;
  const judge = async (result: CanaryResult) => {
    if (!testTurn || judged) return;
    judged = true;
    try {
      if (!(await recordCanaryResult(d.db, testTurn, result, d.now?.() ?? new Date()))) return;
      const family = hostFamily(testTurn.url);
      const held = (await heldGroups(d.db, app.userId)).find((g) => g.family === family);
      if (held) void d.push?.(app.userId, groupHeldMessage(held.applicationIds.length)).catch(() => {});
      log.warn({ held: held?.applicationIds.length ?? 0 }, "batch.group_held");
    } catch (e) {
      log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "batch.judge_failed");
    }
  };
  /** Name and email, kept out of timeline labels and the question bank. */
  let personal: readonly string[] = [];
  const questions = createQuestionRecorder({ db: d.db, userId: app.userId, jobUrl: app.jobUrl, log, personal: () => personal });
  // Written before each status change the user sees, so the review panel is there when it refreshes.
  const report = createReportBuffer({
    db: d.db, userId: app.userId, applicationId: id, attempt, log, ...(d.eeoKeyring ? { keyring: d.eeoKeyring } : {}),
    seen: (entries) => questions.seen(entries),
  });
  const readKeyring = (): EeoKeyring | null => {
    try {
      return (d.eeoKeyring ?? loadEeoKeyring)();
    } catch {
      return null;
    }
  };
  const timeline = createRunRecorder({
    db: d.db, userId: app.userId, applicationId: id, attempt, log, redact: () => personal,
    publish: (channel, message) => d.redis.publish(channel, message),
    ...(d.env.RUN_SNAPSHOTS && d.storage ? { snapshots: d.storage } : {}),
  });
  // Parked answers (domain/prepared.ts): what an earlier park left, and what this run would leave.
  let prior: PriorPrepared | null = null;
  let capture = createPreparedCapture();
  let tailoredOnForm: string | null = null;
  /** The job post as this run read it. */
  let sentPosting = "";
  /** The uploaded resume was tailored automatically and needs reading before an automatic submission. */
  let resumeUnread = false;
  let gateNotes: string[] = [];
  /** The handoff's own words, kept when no field is named: a card must never say "something" and nothing else. */
  let namedNote: string | null = null;
  /** When the user last changed something on the form (a parked run waits for them to be idle). */
  let activeAt = 0;
  let formSeen: string | undefined;
  /** Whether the user touched the form during the current (or last) wait. */
  let formChanged = false;
  let userActed = false;
  /** An earlier wait of this run in which the user changed the form. */
  let changedBefore = false;
  /** The latest look at the form, for naming what is still empty. */
  let lastFields: readonly RecheckField[] = [];
  // Proof before Ready (domain/proof.ts). The stored proof is of the form as it was when checked: a change after it
  // removes it at once, and it is taken again.
  let proofNow: ProofResult | null = null;
  let proofStale = false;
  let reprove: ((page: PageLike) => Promise<void>) | null = null;
  const fixedValues = new Map<string, readonly string[]>();
  const dropProof = async (): Promise<void> => {
    proofNow = null;
    await deleteProof(d.db, app.userId, id).catch(() => log.warn("could not remove the old form check"));
  };
  /** Saves a check and, for a proven form, the pictures of it. A failed picture never affects the proof. */
  const recordProof = async (result: ProofResult, pictures: () => Promise<Buffer[]>): Promise<void> => {
    proofNow = result;
    proofStale = false;
    let stored = 0;
    if (d.storage) {
      try {
        for (let n = 0; n < MAX_PROOF_PICTURES; n++) await d.storage.delete(newProofKey(app.userId, id, attempt, n));
        for (const image of isProven(result) ? (await pictures()).slice(-MAX_PROOF_PICTURES) : []) {
          await d.storage.put(newProofKey(app.userId, id, attempt, stored), image);
          stored += 1;
        }
      } catch (e) {
        log.warn({ event: "proof.picture", outcome: "ERROR", errName: e instanceof Error ? e.name : "unknown" }, "automation");
      }
    }
    try {
      await saveProof(d.db, { userId: app.userId, applicationId: id, attempt, result, pictures: stored });
    } catch (e) {
      // Without a stored proof the form is never called ready.
      proofNow = null;
      log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not save the form check");
    }
  };
  /** Greenhouse is asking for its emailed security code (domain/security-code.ts). */
  let codeStep = false;
  /** Looks for that step at the page to review; set per handoff. */
  let watchCode: ((page: PageLike) => Promise<void>) | null = null;
  const seeForm = (read: readonly RecheckField[]) => {
    // Its boxes are never captured, learned or kept.
    const fields = read.filter((f) => !isSecurityCodeLabel(f.label));
    lastFields = fields;
    capture.observe(fields, hadControl);
    const now = JSON.stringify(fields.map((f) => [f.label, f.filled, f.value ?? null]));
    if (formSeen !== undefined && now !== formSeen) {
      activeAt = Date.now();
      formChanged = true;
      proofStale = true;
    }
    formSeen = now;
  };

  /**
   * An attempt stopped at a wall, or with nothing filled, does not hide how far an earlier one got: that one's report
   * is added to this attempt's.
   */
  const keepFurthest = async (reason: HumanReason, own: readonly FillReportEntry[]): Promise<void> => {
    if (reason === "FINAL_REVIEW") return;
    const filled = own.filter((e) => e.outcome === "FILLED" || e.outcome === "AI_FILLED" || e.outcome === "AI_DRAFT").length;
    if (reason === "UNKNOWN_FIELD" && filled > 0) return;
    const earlier = await furthestEarlierEntries(d.db, app.userId, id, attempt, filled, readKeyring());
    const seen = new Set(own.map((e) => `${e.label}|${e.kind}`));
    for (const e of earlier ?? []) if (!seen.has(`${e.label}|${e.kind}`)) report.add(e);
  };
  /**
   * Saves the filled state so the attempt can end as PREPARED. False (the attempt ends as before) when Submit may have
   * been pressed or nothing could be written.
   */
  const park = async (page: PageLike | undefined, reason: HumanReason, humanTouched: boolean): Promise<boolean> => {
    try {
      await settleCheckpoints();
      if (pressedSubmit || (await getAutoSubmitAttempt(d.db, id)) !== null) return false;
      // No page: it is gone or in an unknown state, so what was already read is what is kept.
      if (page && d.filler.recheck) {
        if (!hadControl && (await d.redis.get(controlInputKey(id)).catch(() => null)) !== null) hadControl = true;
        await withTimeout(d.filler.recheck(page, app.jobUrl), RECHECK_TIMEOUT_MS, "form recheck")
          .then(seeForm)
          .catch((e: unknown) => log.debug({ errName: e instanceof Error ? e.name : "unknown" }, "form recheck skipped"));
      }
      // Changed since it was checked: checked again while the page is there, else no longer called checked.
      if (proofStale) await (page && reprove ? reprove(page) : dropProof());
      const own = report.entries();
      // What this attempt would keep, taken before an earlier attempt's report is carried over.
      const answers = capture.answers(own);
      await keepFurthest(reason, own).catch(() => log.warn("could not carry the earlier report over"));
      const entries = report.entries();
      parkedForReview = reason === "FINAL_REVIEW" && neededLabels(entries).length === 0;
      const saved = await savePrepared(
        d.db,
        {
          userId: app.userId, applicationId: id, attempt, reason, humanTouched, tailoredResumeId: tailoredOnForm,
          answers, needs: neededLabels(entries), notes: gateNotes,
        },
        readKeyring(),
      );
      if (saved) {
        // The report first: what the park waits for is read back from it.
        await report.flush();
        await recordWaiting(d.db, app.userId, id, { reason, entries, keyring: readKeyring() })
          .catch(() => log.warn("could not note what the application waits for"));
      }
      return saved;
    } catch (e) {
      // Never the error itself: a database error can quote the query parameters.
      log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not park the application");
      return false;
    }
  };
  /**
   * The user's answers are written as they are read, without parking: a run that then fails, or a worker that dies,
   * still leaves them for the retry. Never fails the run.
   */
  let keptAnswers = "";
  const keepAnswers = async (reason: HumanReason): Promise<void> => {
    try {
      const keyring = readKeyring();
      if (!keyring) return;
      const entries = report.entries();
      const answers = capture.answers(entries);
      const now = JSON.stringify(answers);
      if (answers.length === 0 || now === keptAnswers) return;
      await savePrepared(
        d.db,
        { userId: app.userId, applicationId: id, attempt, reason, humanTouched: true, tailoredResumeId: tailoredOnForm, answers, needs: neededLabels(entries), notes: gateNotes },
        keyring,
      );
      keptAnswers = now;
    } catch (e) {
      log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not keep the answers");
    }
  };
  /**
   * The checkpoint: the answers and the report so far, written while the run goes on (encrypted, the same never-kept
   * list), so a crash, kill -9 or lost runner never starts from nothing. One write at a time; none after Submit.
   */
  let writing: Promise<void> = Promise.resolve();
  let soon: NodeJS.Timeout | undefined;
  const checkpoint = (): Promise<void> => {
    writing = writing.then(async () => {
      try {
        const entries = report.entries();
        if (pressedSubmit || entries.length === 0 || (await getAutoSubmitAttempt(d.db, id)) !== null) return;
        await report.flush();
        await savePrepared(
          d.db,
          {
            userId: app.userId, applicationId: id, attempt, reason: waitingFor ?? "UNKNOWN_FIELD", checkpoint: true,
            humanTouched: userAwaited || userActed || formChanged || changedBefore, tailoredResumeId: tailoredOnForm,
            answers: capture.answers(entries), needs: neededLabels(entries), notes: gateNotes,
          },
          readKeyring(),
        );
      } catch (e) {
        log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not write the checkpoint");
      }
    });
    return writing;
  };
  const checkpointSoon = () => {
    soon ??= setTimeout(() => {
      soon = undefined;
      void checkpoint();
    }, 500);
  };
  /** Nothing of the checkpoint is left in flight, so it cannot overwrite what is written next. */
  const settleCheckpoints = async () => {
    clearTimeout(soon);
    soon = undefined;
    await writing;
  };
  /** Someone had the live view's mouse or keyboard during this run. */
  let hadControl = false;
  /** The run was ended by someone else (cancel, reaper): their record stands. */
  let endedOutside = false;
  /** A "Ready" or "needs you" push went out for this run. */
  let told = false;
  const ac = new AbortController();
  d.active.set(id, ac);
  const abortWith = (code: FailureCode, msg: string) => ac.abort(new RunAbort(code, msg));
  const clock = new RunClock(d.env.RUN_TIMEOUT_MS, () => abortWith("RUN_TIMEOUT", "Run exceeded its time budget"));
  const blocking = d.createBlockingRedis();
  // The watcher blocks on its own connection so it never queues behind the human-wait reads.
  const watchConn = d.createBlockingRedis();
  const key = signalsStreamKey(id);

  let containerId: string | undefined;
  let browser: BrowserHandle | undefined;

  // Teardown primitives. Both are safe to call twice: the close promise is shared and a second removal is a no-op.
  let browserClosed: Promise<void> | undefined;
  const closeBrowser = (): Promise<void> => {
    if (!browser) return Promise.resolve();
    browserClosed ??= withTimeout(browser.close(), TEARDOWN_TIMEOUT_MS, "browser close").catch((e: unknown) => {
      log.warn({ err: e }, "could not close the browser connection");
    });
    return browserClosed;
  };
  const forceRemove = (cid: string): Promise<void> =>
    withTimeout(d.docker.forceRemove(cid), TEARDOWN_TIMEOUT_MS, "container removal").catch((e: unknown) => {
      log.error({ err: e }, "could not force-remove the runner");
    });
  // On abort, pull the browser and container out from under the filler: every in-flight Playwright call rejects at once.
  let hardAborted: Promise<unknown> = Promise.resolve();
  ac.signal.addEventListener(
    "abort",
    () => {
      const code = ac.signal.reason instanceof RunAbort ? ac.signal.reason.code : "AUTOMATION_ERROR";
      log.warn({ code }, "run.hard_abort");
      hardAborted = Promise.all([closeBrowser(), containerId ? forceRemove(containerId) : undefined]);
    },
    { once: true },
  );
  if (d.shutdown?.aborted) abortWith("WORKER_SHUTDOWN", "Worker is shutting down");

  const readSignals = async (conn: Redis, lastId: string, blockMs: number) => {
    const res = (await conn.xread("BLOCK", blockMs, "STREAMS", key, lastId)) as Array<[string, Array<[string, string[]]>]> | null;
    if (!res) return { signals: [], lastId };
    const parsed = parseSignalEntries(res[0][1]);
    return { signals: parsed.signals, lastId: parsed.lastId ?? lastId };
  };
  /** How far the human waits have read, so a swap sent between two waits is not lost. */
  let swapCursor = "0-0";
  const streamTip = async () => {
    const last = (await d.redis.xrevrange(key, "+", "-", "COUNT", 1)) as Array<[string, string[]]>;
    return last[0]?.[0] ?? "0-0";
  };

  /** Read-only rechecks during a human wait. One at a time: a tick is skipped while a read is still out. */
  const startRechecks = (page: PageLike) => {
    let reading: Promise<unknown> | undefined;
    let last: Promise<void> = Promise.resolve();
    const run = (): Promise<void> => {
      const look = d.filler.recheck?.bind(d.filler);
      if (!look || reading) return last;
      const read = look(page, app.jobUrl);
      // Stays set until the page call itself settles, even if we stop waiting for it.
      reading = read;
      const done = () => { reading = undefined; };
      void read.then(done, done);
      last = withTimeout(read, RECHECK_TIMEOUT_MS, "form recheck")
        .then(async (fields) => {
          if (ac.signal.aborted) return;
          // Known before the look is taken in: a change the user typed is theirs, any other is not.
          if (!hadControl && (await d.redis.get(controlInputKey(id)).catch(() => null)) !== null) hadControl = true;
          seeForm(fields);
          if (watchCode) await watchCode(page);
          if (proofStale && reprove) {
            await dropProof();
            await reprove(page);
          }
          if (report.recheck(fields)) await report.flush();
          if (formChanged && waitingFor) await keepAnswers(waitingFor);
        })
        .catch((e: unknown) => log.debug({ errName: e instanceof Error ? e.name : "unknown" }, "form recheck skipped"));
      return last;
    };
    const timer = setInterval(() => void run(), d.recheckIntervalMs ?? RECHECK_INTERVAL_MS);
    return {
      stop: () => clearInterval(timer),
      /** Waits out a read in progress, then reads once more. */
      now: async () => {
        await last;
        await run();
      },
    };
  };

  // Watches the whole run (start-up, automation and the human wait) for CANCEL and for a status change made elsewhere.
  // It reads the stream from the beginning: signals carry the attempt, so one sent during a slow start is not lost.
  let watching = true;
  const watch = async () => {
    let cursor = "0-0";
    while (watching && !ac.signal.aborted) {
      try {
        const r = await readSignals(watchConn, cursor, WATCH_INTERVAL_MS);
        cursor = r.lastId;
        if (!watching) return;
        if (r.signals.some((s) => s.kind === "CANCEL" && s.attempt === attempt)) {
          abortWith("CANCELLED", "Cancelled by user");
          return;
        }
        const [row] = await d.db
          .select({ status: applications.status, attemptCount: applications.attemptCount, failureCode: applications.failureCode })
          .from(applications)
          .where(and(eq(applications.id, id), eq(applications.userId, app.userId)));
        if (!watching) return;
        if (!row || row.attemptCount !== attempt || !isLive(row.status)) {
          endedOutside = true;
          abortWith(FAILURE_CODES.find((c) => c === row?.failureCode) ?? "CANCELLED", "The run was ended outside this worker");
        }
      } catch (e) {
        if (!watching) return;
        log.warn({ err: e }, "cancel watcher read failed; retrying");
        await new Promise((res) => setTimeout(res, WATCH_INTERVAL_MS));
      }
    }
  };
  /**
   * Answers sent while the run was closing: the signal would never be read, so they are saved as a prepared
   * application's answers instead.
   */
  const absorbAnswers = async (): Promise<void> => {
    try {
      const sent = parseSignalEntries((await d.redis.xrange(key, "-", "+")) as Array<[string, string[]]>);
      for (const sig of sent.signals) {
        if (sig.kind !== "FILL_FIELD" || sig.attempt !== attempt || sig.userId !== app.userId) continue;
        const entry = report.entries().find((e) => e.label === sig.label);
        if (!entry || entry.fix?.at === sig.at) continue;
        const consent = sig.values.length === 1 && sig.values[0] === CONSENT_VALUE ? consentTick(entry, report.entries()) : null;
        if (consent) await savePreparedConsent(d.db, app.userId, id, { label: sig.label, wording: consent.wording, at: sig.at }, readKeyring());
        else await savePreparedFix(d.db, app.userId, id, { label: sig.label, values: sig.values, at: sig.at }, readKeyring());
      }
    } catch (e) {
      log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not keep a late answer");
    }
  };
  const stopWatcher = () => {
    watching = false;
    watchConn.disconnect();
  };
  void watch();

  let current: "RUNNING" | "AWAITING_HUMAN" = "RUNNING";
  timeline.step("OPENED", { label: URL.canParse(app.jobUrl) ? new URL(app.jobUrl).hostname : "Job page" });
  /** The page as it is now, for the SUBMITTED step. */
  let submittedShot: string | null = null;
  let pageRef: PageLike | undefined;
  let everAwaited = false;
  /** The latest handoff's reason. */
  let waitingFor: HumanReason | undefined;
  /** For the site's track record: the latest handoff's code, a missing Submit button, and what stopped the filler. */
  let handoffCode: string | undefined;
  let noSubmitButton = false;
  let broke: { code: string; transient: boolean } | null = null;
  /** The run ended by something thrown, not by a result. */
  let thrown: unknown;
  // A wait the user ended (or may have), as against one the verification inbox ended.
  let userAwaited = false;
  let mailUsed = false;
  let inboxWatch: InboxWatch | null = null;
  // Automatic submission: tried at most once per run.
  let autoTried = false;
  let pressedSubmit = false;
  let autoConfirmed = false;
  // The user's own "Submit" tap: confirmed by the site, or pressed and still waiting to be.
  let userConfirmed = false;
  let userClaimId: string | null = null;
  let parkedForReview = false;
  let delayRun = false;
  let runnerHost = runnerHostName(id);
  let steps: ReturnType<FormFiller["run"]> | undefined;
  let handoffTenant: string | undefined;
  /** Fields already pictured for the "Just the question" screen. */
  const croppedLabels = new Set<string>();
  let outcome: { to: "SUBMITTED" } | { to: "FAILED"; code: FailureCode; reason: string } = {
    to: "FAILED", code: "AUTOMATION_ERROR", reason: "Automation ended without a result",
  };

  // The worker is restarting (drain-plan.ts decides; this does it).
  let drainParked = false;
  let drainRequeue = false;
  const drainAction = (state: "RUNNING" | "AWAITING_HUMAN") =>
    decideDrain({
      state, pressedSubmit, humanInvolved: everAwaited || prior?.humanTouched === true,
      canReplay: readKeyring() !== null,
      restartRequeued: payload.restartRequeued === true, graceExpired: d.drain?.graceExpired() ?? false, maxExpired: false,
    });
  /** Parks because of the restart, saying so on the prepared application. */
  const parkForRestart = async (page: PageLike, reason: HumanReason, humanTouched: boolean): Promise<boolean> => {
    const notes = gateNotes;
    gateNotes = [PAUSED_FOR_UPDATE_NOTE, ...notes.filter((n) => n !== PAUSED_FOR_UPDATE_NOTE)];
    const parked = await park(page, reason, humanTouched);
    if (parked) drainParked = true;
    else gateNotes = notes;
    return parked;
  };
  const joined = d.drain?.join(app.userId, {
    // A running application that is past its grace. Waiting ones are parked from inside their wait.
    expire: async () => {
      if (ac.signal.aborted || current !== "RUNNING") return;
      const action = drainAction("RUNNING");
      if (action === "REQUEUE") {
        // Read again from the database: unreadable counts as pressed, and the run is left alone.
        if (await getAutoSubmitAttempt(d.db, id).then((a) => a !== null, () => true)) return;
        drainRequeue = true;
      } else if (action === "PARK") {
        // Reopened and not on a page yet: the earlier prepared application still holds the answers.
        if (pageRef) await parkForRestart(pageRef, "UNKNOWN_FIELD", everAwaited);
        else if (prior) drainParked = true;
      } else {
        return;
      }
      if (ac.signal.aborted || current !== "RUNNING") return;
      abortWith("WORKER_SHUTDOWN", "Worker is restarting");
    },
    end: () => abortWith("WORKER_SHUTDOWN", "Worker is shutting down"),
  });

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
    let startWatch: ReturnType<typeof createStartStopwatch> | undefined;
    for (let i = 1; i <= 3 && !containerId; i++) {
      const watch = createStartStopwatch();
      try {
        const cid = await untilAborted(
          d.docker.createAndStart(spec, () => watch.mark("create")),
          ac.signal,
          (late) => void forceRemove(late),
        );
        watch.mark("start");
        containerId = cid;
        const isAlive = async () => !isContainerGone((await d.docker.inspectRunner(cid)).status);
        runnerHost = await resolveRunnerHost(d.docker, cid, d.env.RUNNER_NETWORK, runnerHostName(id), ac.signal);
        watch.mark("ip");
        await untilAborted(
          d.docker.waitHealthy(runnerHealthUrl(runnerHost), d.env.RUNNER_HEALTH_TIMEOUT_MS, ac.signal, isAlive),
          ac.signal,
        );
        watch.mark("health");
        startWatch = watch;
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

    browser = await untilAborted(d.connectBrowser(runnerCdpUrl(runnerHost), secret), ac.signal, (late) => {
      void late.close().catch((e: unknown) => log.warn({ err: e }, "could not close a late browser connection"));
    });
    const page = await untilAborted(browser.page(), ac.signal);
    pageRef = page;
    if (startWatch) {
      startWatch.mark("cdp");
      log.info({ ...startWatch.snapshot() }, "run.start_timing");
    }

    // Scoped by the application's owner: the profile must belong to the same user as the application.
    const [prof] = await d.db
      .select({
        profileId: candidateProfiles.id,
        eeoDefaults: candidateProfiles.eeoDefaults,
        resumeData: candidateProfiles.resumeData,
        preferences: candidateProfiles.preferences,
        commonAnswers: candidateProfiles.commonAnswers,
        baseResumeKey: candidateProfiles.baseResumeKey,
      })
      .from(applications)
      .innerJoin(
        candidateProfiles,
        and(eq(candidateProfiles.id, applications.candidateProfileId), eq(candidateProfiles.userId, applications.userId)),
      )
      .where(eq(applications.id, id));
    if (!prof) throw new RunAbort("AUTOMATION_ERROR", "Candidate profile not found for this application", true);
    const basics = resumeDataSchema.shape.basics.parse(prof.resumeData.basics);
    const fullResume = resumeDataSchema.safeParse(prof.resumeData);
    const resume: ResumeData = fullResume.success
      ? fullResume.data
      : { schemaVersion: 1, basics, work: [], education: [], skills: [], certifications: [], projects: [] };
    if (!fullResume.success) log.warn("stored resume failed full validation; answering from basics only");
    const prefsParsed = applicationPreferencesSchema.safeParse(prof.preferences);
    if (!prefsParsed.success) log.warn("stored preferences failed validation; ignoring them");
    const commonParsed = commonAnswersSchema.safeParse(prof.commonAnswers);
    if (!commonParsed.success) log.warn("stored common answers failed validation; ignoring them");
    const setup = await loadSetupInput(d.db, app.userId, readKeyring()).catch(() => {
      log.warn("could not load the setup answers");
      return undefined;
    });
    const answers = buildCandidateAnswers(resume, prefsParsed.success ? prefsParsed.data : {}, commonParsed.success ? commonParsed.data : undefined, setup);
    // Without these the two questions they answer simply stay the user's.
    answers.employerName = app.company?.trim() || undefined;
    answers.jobOrigin = await getJobOrigin(d.db, app.userId, id).catch(() => undefined);
    answers.jobOutsideUS = (await getJobOutsideUS(d.db, app.userId, id).catch(() => false)) || undefined;
    if (answers.noOutsideApplications) {
      answers.appliedCompanyKeys = await getAppliedCompanyKeys(d.db, app.userId, id).catch(() => {
        log.warn("could not load the earlier applications");
        return undefined;
      });
    }

    // Decrypted here, in this process, and handed to the filler as its own object: never in a job payload, a log or an error.
    const eeoRead = eeoForFill(prof.eeoDefaults, prof.profileId, d.eeoKeyring);
    if (eeoRead.unavailable) log.warn("eeo_unavailable");

    const tailorFailed = (e: unknown) => log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "resume tailoring step failed");
    let resumeFile: FileUpload | null = null;
    // Read before the file is chosen, so an approval made in between cannot clear it. A failed read holds.
    let approvedUnread = true;
    if (d.tailoring) {
      approvedUnread = await approvedNeedsReading(d.db, app.userId, id).catch(() => true);
      resumeFile = await d.tailoring.approvedResume(app.userId, id).catch((e: unknown) => {
        tailorFailed(e);
        return null;
      });
    }
    const tailoredUsed = resumeFile !== null;
    resumeUnread = tailoredUsed && approvedUnread;
    // Another of the user's resumes may suit this job better, or they picked one (domain/resume-pick.ts).
    if (!resumeFile && prof.baseResumeKey) {
      const picked = await resumeForJob(d.db, app.userId, id, async (key) => {
        const file = await d.loadResume(key);
        return file ? resumeText(file.buffer) : "";
      }).catch(() => null);
      if (picked && picked.key !== prof.baseResumeKey) {
        try {
          const other = await d.loadResume(picked.key);
          resumeFile = other && { ...other, resume: { key: picked.key, tailored: false } };
        } catch (e) {
          log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not load the picked resume; using the main one");
        }
      }
    }
    if (!resumeFile && prof.baseResumeKey) {
      try {
        const original = await d.loadResume(prof.baseResumeKey);
        resumeFile = original && { ...original, resume: { key: prof.baseResumeKey, tailored: false } };
      } catch (e) {
        log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not load the stored resume; continuing without it");
      }
    }
    if (tailoredUsed) tailoredOnForm = await getApprovedTailoredId(d.db, app.userId, id).catch(() => null);
    personal = [basics.fullName, basics.email];
    /** The picture of the form, and in the log why there is or is not one (a code only). */
    const proofShot = async (at: PageLike, cover: readonly string[]): Promise<Buffer | null> => {
      const { outcome, picture } = await captureProofPicture(at, cover);
      autoLog("proof.picture", { outcome });
      return picture;
    };
    const autoLog: AutomationLog = (event, data) => {
      log.info({ event, ...data }, "automation");
      if (event.endsWith(".fields_found") || event === "agent.step") {
        timeline.step("PAGE", { label: "Application form" });
        // A new page: what the last one holds is saved.
        void checkpoint();
      }
    };

    prior = await loadPrepared(d.db, app.userId, id, readKeyring()).catch((e: unknown) => {
      log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not load the prepared answers");
      return null;
    });
    capture = createPreparedCapture(prior?.answers);
    /** Parked earlier and opened again, as against a checkpoint of a run that was lost. */
    const reopened = prior !== null && !prior.checkpoint;
    const [queued] = await d.db
      .select({ actor: applicationEvents.actor })
      .from(applicationEvents)
      .where(and(eq(applicationEvents.applicationId, id), eq(applicationEvents.toStatus, "QUEUED")))
      .orderBy(desc(applicationEvents.createdAt))
      .limit(1);
    /** The user tapped to open or retry this one, so they are probably here. */
    const openedByUser = attempt > 0 && queued?.actor === "USER";
    // "I agree" given while no form was open: this run's only, gone once read.
    let grant = await takeConsentGrant(d.db, app.userId, id, attempt, readKeyring()).catch(() => null);
    /** Who wrote each replayed answer, by report label. */
    const replayed = new Map<string, { origin: PreparedOrigin; typed?: true | undefined; was?: PreparedWas | undefined; wrote?: PreparedWrote | undefined }>();
    /** The parked answers for a question, without "yours" on an old copy of what the rules say. */
    const parkedFor = (q: { label: string; kind: string; options?: readonly string[] | undefined }) =>
      demoteRuleCopies(prior?.answers ?? [], q.label, mappedValues({ ...q, required: true }, answers));

    // The app stores no job posting text for an application, so only the company and title are sent.
    const facts = await getResumeFacts(d.db, app.userId, prof.profileId).catch((e: unknown) => {
      log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not load the resume facts");
      return undefined;
    });
    /** What a model would be told today, and what a parked answer of one is judged against. */
    const today = buildAiContext({
      resume, answers, ...(commonParsed.success ? { common: commonParsed.data } : {}), ...(facts ? { facts } : {}),
      job: { company: app.company, title: app.role },
    });
    const ai = d.ai?.createSession(app.userId, today, knownFacts(answers), "FORM");

    await questions.load(setup ? { facts: setup.facts, certificationNames: answers.certificationNames ?? [] } : undefined);
    if (ai) ai.intents = questions.intents;

    let pastAnswers = await listLearnedAnswers(d.db, app.userId).catch((e: unknown) => {
      log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not load learned answers");
      return [];
    });
    /** "This is wrong": outranks every other route. */
    let corrections = await listCorrections(d.db, app.userId, readKeyring()).catch((e: unknown) => {
      log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not load corrections");
      return [];
    });
    /** What a correction said about each question it spoke for, by report label. */
    const verdicts = new Map<string, "answer" | "ask" | "blank">();
    const learned = {
      answers: pastAnswers,
      reload: async () => {
        corrections = await listCorrections(d.db, app.userId, readKeyring()).catch(() => corrections);
        pastAnswers = await listLearnedAnswers(d.db, app.userId).catch(() => pastAnswers);
        return pastAnswers;
      },
      used: (answerId: string) => {
        if (answerId.startsWith(PREPARED_ID_PREFIX) || answerId.startsWith(CORRECTION_ID_PREFIX)) return;
        void markLearnedAnswerUsed(d.db, app.userId, answerId).catch(() => log.warn("could not count a learned answer"));
      },
    };

    const autoSubmitOn = d.storage
      ? await getAutoSubmitSettings(d.db, app.userId).then((s) => s.enabled, () => false)
      : false;

    const timeZone = await getOvernightSettings(d.db, app.userId).then((s) => s.timeZone, () => undefined);

    ac.signal.throwIfAborted();
    clock.start();

    // "Tailor and use automatically": off, or with an approved version already in hand, nothing changes.
    const autoTailor =
      d.tailoring && !tailoredUsed ? await d.tailoring.autoUse(app.userId).catch((e: unknown) => (tailorFailed(e), false)) : false;
    /** Every resume goes up under the candidate's own name, a tailored one too: the name must not give that away. */
    const named = ({ name, mimeType, buffer }: FileUpload): FileUpload => ({ name: resumeFileName(basics.fullName, name), mimeType, buffer });
    /** Which stored file `profile.resume` is. */
    let resumeSource = resumeFile?.resume;
    const profile: FillerContext["profile"] = { fullName: basics.fullName, email: basics.email, answers, resume: resumeFile && named(resumeFile) };
    let tailorTried = false;
    let capturedPosting = "";
    const onDescription = async (text: string): Promise<void> => {
      capturedPosting = text;
      sentPosting = text;
      answers.requiredEducation = requiredEducation(text, answers.educationField);
      // A warning only: the run goes on.
      if (asksActiveClearance(text)) {
        await recordClearanceAsk(d.db, app.userId, id).catch(() => log.warn("could not note the posting requirement"));
      }
      const tailoring = d.tailoring;
      if (!tailoring) return;
      if (!autoTailor || tailorTried || profile.resumeReached) {
        // Not waited for: a draft for the user, never this upload.
        if (!tailorTried) void tailoring.captured(app.userId, id, text).catch(tailorFailed);
        return;
      }
      tailorTried = true;
      // The model's time is bounded by its own timeout, not taken from the run's budget.
      clock.pause();
      try {
        const result = await tailoring.tailorNow(app.userId, id, text, ac.signal);
        // Unchanged if the upload point was passed meanwhile: the form holds what it was given.
        if (result.kind === "TAILORED" && !ac.signal.aborted && !profile.resumeReached) {
          profile.resume = named(result.file);
          resumeSource = result.file.resume;
          resumeUnread = result.readFirst !== false;
          tailoredOnForm = await getApprovedTailoredId(d.db, app.userId, id);
        }
      } catch (e) {
        tailorFailed(e);
      } finally {
        if (watching && !ac.signal.aborted) clock.start();
      }
    };
    /** No description before the upload point: say why the normal resume went out. Once. */
    const noteNoPosting = async (): Promise<void> => {
      if (!autoTailor || tailorTried || !profile.resumeReached) return;
      tailorTried = true;
      await d.tailoring?.usedDefault(app.userId, id, "NO_POSTING_BEFORE_UPLOAD").catch(tailorFailed);
    };

    const vaultKeys = (d.vaultKeyring ?? usableVaultKeyring)();
    const workday = vaultKeys ? createWorkdayVault(d.db, app.userId, {
      company: app.company, profileEmail: basics.email,
      takeChoice: (tenantHost) => takePendingChoice(d.redis, app.userId, id, tenantHost),
    }, vaultKeys) : null;
    const accounts = vaultKeys ? createSiteVault(d.db, app.userId, {
      company: app.company, profileEmail: basics.email,
      takeChoice: (host) => takePendingChoice(d.redis, app.userId, id, host),
    }, vaultKeys) : null;

    const coverLetter = await d.coverLetters
      ?.forRun(app.userId, id, {
        signal: ac.signal,
        posting: () => capturedPosting,
        pause: () => clock.pause(),
        resume: () => {
          if (watching && !ac.signal.aborted) clock.start();
        },
      })
      .catch((e: unknown) => {
        log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "cover letters unavailable");
        return null;
      });

    const inbox = d.mail ? await d.mail.open(app.userId, app.company).catch(() => (log.warn("verification inbox unavailable"), null)) : null;

    const known = knownValues(resume, answers);
    const keepStructure = d.env.FAILURE_SNAPSHOTS
      ? createFailureCapture({
          page, ats: app.atsProvider ?? "unknown", log: autoLog,
          known,
          save: async (record) => void (await saveFailureSnapshot(d.db, app.userId, record)),
        })
      : undefined;
    const failedForms = d.env.FORM_LIBRARY ? createFailedForms({ page, known, log: autoLog, save: (row) => saveFormCopy(d.db, app.userId, row) }) : undefined;
    const snapshot = async (field: FailedField): Promise<void> => {
      if (!field.entry) await keepStructure?.(field);
      await failedForms?.failed(field);
    };

    const boardHint = await loadBoardHint(d.db, app.url);
    report.saved(profile.answers);
    steps = d.filler.run({
      ...(boardHint ? { boardHint } : {}),
      page, jobUrl: app.jobUrl, signal: ac.signal, log: autoLog,
      userEdits: () => ({ formTouched: hadControl, values: fixedValues }),
      ...(d.storage ? { proofShot } : {}),
      snapshot,
      ...(failedForms ? { formSeen: failedForms.seen } : {}),
      report: (entry) => {
        const hit = entry.source === "past_answer" ? replayed.get(entry.label) : undefined;
        const relabeled = hit ? relabelReplayed(entry, hit.origin, hit.was, hit.typed, hit.wrote) : entry;
        const reported = withReceipt(withAttachedFile(relabeled, profile.resume && { name: profile.resume.name, resume: resumeSource }, app.company), { corrected: verdicts.get(entry.label), replayed: hit?.typed === true, past: pastAnswers });
        report.add(reported);
        timeline.field(reported);
        checkpointSoon();
      },
      prepared: (question) => {
        const found = findPrepared(question, parkedFor(question));
        const hit = found && stillAllowed(question, found, today, knownFacts(profile.answers)) ? found : null;
        if (hit) replayed.set(reportLabelKey(question.label), { origin: hit.origin, typed: hit.typed, was: hit.was, wrote: hit.wrote });
        return hit;
      },
      corrected: (question) => {
        const found = correctionForRun(question, corrections, parkedFor(question));
        if (!found) return null;
        const key = reportLabelKey(question.label);
        if (found.replayed) {
          const typed = found.verdict.do === "answer" ? (found.verdict.hit as PreparedHit).typed : undefined;
          replayed.set(key, { origin: "you", typed });
        }
        else verdicts.set(key, found.verdict.do);
        return found.verdict;
      },
      profile,
      eeo: eeoRead.eeo,
      ...(timeZone ? { timeZone } : {}),
      learned,
      upcoming: () =>
        loadForecasts(d.db, app.userId, [id], readKeyring()).then((m) => (m.get(id) ?? []).map((q) => q.labelKey), () => []),
      ...(ai ? { ai } : {}),
      ...(autoSubmitOn ? { autoSubmit: true } : {}),
      ...(workday ? { workday } : {}),
      ...(accounts ? { accounts } : {}),
      ...(coverLetter ? { coverLetter } : {}),
      ...(inbox ? { mailbox: true } : {}),
      onDescription,
      note: (label) => timeline.step("PAGE", { label }),
      ...(browser.tabs ? { tabs: browser.tabs } : {}),
    });
    for (;;) {
      // Raced against the abort: a filler stuck outside Playwright (or on a hung page) must not keep the run open.
      const next = await untilAborted(steps.next(), ac.signal);
      ac.signal.throwIfAborted();
      await noteNoPosting();
      if (next.done) break;
      const step = next.value;
      if (step.kind === "CONTINUE") continue;
      if (step.kind === "SUBMITTED") {
        outcome = { to: "SUBMITTED" };
        break;
      }

      // Kept for a park: the prepared application's account card needs the tenant (db/workday-accounts.ts).
      handoffTenant = step.workday?.tenantHost;
      // A CAPTCHA or sign-in says nothing about the filler; anything about the form does.
      if (step.code || step.reason === "UNKNOWN_FIELD" || step.reason === "FINAL_REVIEW") {
        await judge(canaryResultAtHandoff({ code: step.code, failedFields: report.entries().filter((e) => e.outcome === "FAILED").length }));
      }
      waitingFor = step.reason;
      handoffCode = step.code;
      // NEEDS_HUMAN: stop all input, only observe.
      clock.pause();

      let detail = step.detail;
      codeStep = false;
      watchCode = null;
      // The page to review: what the filler's second look found is stored before anything can call it ready.
      reprove = null;
      if (step.reason === "FINAL_REVIEW") {
        const check = step.proof;
        const take = async (result: ProofResult, cover: readonly string[], at: PageLike) => {
          await recordProof(result, async () => {
            const last = await proofShot(at, cover);
            return last ? [...(check?.pictures ?? []), last] : [];
          });
        };
        await untilAborted(take(check?.result ?? uncheckedProof(d.now?.() ?? new Date()), check?.cover ?? [], page), ac.signal);
        if (check) {
          reprove = async (at) => {
            if ((await d.redis.get(controlInputKey(id)).catch(() => "unknown")) !== null) hadControl = true;
            const next = await check.again(at);
            await take(next.result, next.cover, at);
          };
        }
        const short = proofNow ? proofDetail(proofNow) : UNCHECKED_DETAIL;
        if (short) detail = [short, step.detail].filter(Boolean).join(" ").slice(0, 1500);
      } else {
        await dropProof();
      }
      const checkedDetail = detail;

      // With automatic submission on, the gate decides between one Submit press and the handoff.
      if (autoSubmitOn && d.storage && step.reason === "FINAL_REVIEW" && step.submit && !autoTried && !d.drain?.draining()) {
        autoTried = true;
        const auto = await untilAborted(
          autoSubmit({
            db: d.db, storage: d.storage, userId: app.userId, applicationId: id, attempt, company: app.company, jobUrl: app.jobUrl,
            page, target: step.submit, isConfirmed: step.isResolved, entries: report.entries(), ai, eeoConsented: eeoRead.eeo !== null,
            proven: isProven(proofNow),
            humanTouched: everAwaited, signal: ac.signal, log: autoLog,
            // "Looks good" asks for the form to be filled again, never for it to be sent: Submit stays the user's.
            ...((prior && !prior.autoEligible) || app.approvedAt ? { preparedHold: true } : {}),
            ...(resumeUnread ? { unreadResume: true } : {}),
            onPressed: () => { pressedSubmit = true; },
            onConfirmed: () => { autoConfirmed = true; },
            ...(d.confirmTimeoutMs !== undefined ? { confirmTimeoutMs: d.confirmTimeoutMs } : {}),
          }),
          ac.signal,
        );
        if (auto.kind === "SUBMITTED") {
          outcome = { to: "SUBMITTED" };
          break;
        }
        if (auto.kind === "HANDOFF") {
          codeStep = auto.message === SECURITY_CODE_MESSAGE;
          // A form that asks for the code is not a checked, ready one.
          if (codeStep) {
            await dropProof();
            reprove = null;
          }
          detail = codeStep ? auto.message : [auto.message, checkedDetail].filter(Boolean).join(" ").slice(0, 1500);
          gateNotes = auto.reasons;
          // Only the user can finish this and nobody is here: park it now rather than hold a runner. Not for a run the
          // user opened themselves, and not without a key (the filled form would simply be lost).
          if (auto.parkable && !everAwaited && !reopened && !app.fastLane && readKeyring()) {
            await report.flush();
            if (await park(page, step.reason, false)) {
              outcome = { to: "FAILED", code: "PREPARED", reason: PREPARED_MESSAGE };
              break;
            }
          }
        }
      }

      // A small picture of each field left to the user, before anything can park or close the page (question-crops.ts).
      if (d.storage && !codeStep && step.focusField && (step.reason === "UNKNOWN_FIELD" || step.reason === "FINAL_REVIEW")) {
        await untilAborted(
          captureQuestionCrops({
            page, focus: step.focusField, entries: report.entries(), storage: d.storage, userId: app.userId, applicationId: id,
            attempt, taken: croppedLabels, signal: ac.signal, log,
          }),
          ac.signal,
        );
      }

      // Kept with the parked application, so its card says why nothing was filled.
      gateNotes = step.code === "PRIVACY_NOTICE" ? [step.detail && isNoticeGate(step.detail) ? step.detail : PRIVACY_GATE_MESSAGE] : gateNotes.filter((n) => !isNoticeGate(n) && n !== CODE_WALL_NOTE && n !== MAIL_WORDS.noInbox);
      const nameless = step.reason === "UNKNOWN_FIELD" && !step.code && step.detail && neededLabels(report.entries()).length === 0 ? step.detail : null;
      gateNotes = gateNotes.filter((n) => n !== namedNote);
      namedNote = nameless && !isNoticeGate(nameless) ? nameless : null;
      if (namedNote) gateNotes = [...gateNotes, namedNote];
      if (step.reason === "LOGIN_REQUIRED" && isCodeWall(step.detail)) {
        gateNotes = [...gateNotes, step.detail === MAIL_WORDS.noInbox ? MAIL_WORDS.noInbox : CODE_WALL_NOTE];
      }

      // The site refuses this browser: nothing here can change that, so it is set aside at once for the user's own.
      if (step.code === "SITE_BLOCKED") {
        gateNotes = [SITE_BLOCKED_MESSAGE];
        await report.flush();
        if (await untilAborted(park(page, step.reason, everAwaited), ac.signal)) {
          outcome = { to: "FAILED", code: "PREPARED", reason: PREPARED_MESSAGE };
          break;
        }
      }

      // Restarting: this worker cannot hold the wait, so the form is parked now.
      if (d.drain?.draining() && drainAction("AWAITING_HUMAN") === "PARK") {
        await report.flush();
        if (await untilAborted(parkForRestart(page, step.reason, everAwaited), ac.signal)) {
          outcome = { to: "FAILED", code: "PREPARED", reason: PREPARED_MESSAGE };
          break;
        }
      }

      // An emailed code or link the inbox may find: looked for while we wait.
      const skip = inbox && step.mail ? inbox.skips(step.mail) : null;
      const mailAsk = inbox && step.mail && !d.drain?.draining() && skip === null ? step.mail : null;
      if (skip) {
        log.info({ why: skip }, "mail.skip");
        detail = [SKIP_WORDS[skip], detail].filter(Boolean).join(" ");
      }
      const ownDetail = detail;
      if (mailAsk) detail = [mailAsk.want === "CODE" ? MAIL_WORDS.checkingCode : MAIL_WORDS.checkingLink, ownDetail].filter(Boolean).join(" ");

      // Overnight nobody is there: park the form now and let the next one run (domain/overnight.ts). With something to
      // look for in the inbox, only once that has found nothing.
      const attended = userAwaited || app.fastLane || grant !== null || (reopened && !app.autoReturn && !app.overnightHold);
      const parksNow = async () => parksAtHandoff(await getOvernightSettings(d.db, app.userId), d.now?.() ?? new Date(), attended);
      if (!mailAsk && (await parksNow())) {
        await report.flush();
        if (await untilAborted(park(page, step.reason, everAwaited), ac.signal)) {
          outcome = { to: "FAILED", code: "PREPARED", reason: PREPARED_MESSAGE };
          break;
        }
      }

      const startId = await streamTip();
      // Live-view input is forwarded only while a run waits: anything earlier than this belongs to an earlier wait.
      const waitFrom = Date.now();
      // The choices of what is left to the user or may be changed, so the review panel can offer them (inline fixes).
      if (d.filler.recheck && report.entries().some((e) => !e.options && e.source !== "eeo" && ((e.required && e.outcome === "NEEDS_YOU") || isAnswered(e)) && ["select", "radio", "checkboxes"].includes(e.kind))) {
        await untilAborted(withTimeout(d.filler.recheck(page, app.jobUrl), RECHECK_TIMEOUT_MS, "form recheck"), ac.signal)
          .then((fields) => report.options(fields))
          .catch(() => ac.signal.throwIfAborted());
      }
      await checkpoint();
      await report.flush();
      // Only of a form: a login or CAPTCHA page has nothing worth keeping.
      const handoffShot = codeStep ? null : step.reason === "FINAL_REVIEW" || step.reason === "UNKNOWN_FIELD" ? await untilAborted(timeline.snapshot(page), ac.signal) : null;
      // Looked for now (read-only) so the ready page does not offer a Submit that cannot be pressed.
      const submitAts = step.reason === "FINAL_REVIEW" && d.storage ? step.submit?.ats : undefined;
      const noButton = submitAts && !codeStep ? await untilAborted(checkSubmitButton({ page, ats: submitAts, signal: ac.signal, log: autoLog }), ac.signal) : null;
      noSubmitButton = noButton === "none";
      await transitionApplication(d.db, {
        id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: step.reason, expectedAttempt: attempt, onCommitted: publish,
        ...(detail ? { message: detail } : {}),
        ...(step.code ? { metadata: { reasonCode: step.code } } : {}),
        ...(step.workday ? { metadata: { workdayTenant: step.workday.tenantHost } } : {}),
        ...(step.account ? { metadata: { accountHost: step.account.host, accountSystem: step.account.system } } : {}),
        // The ready page offers "Submit" only when this run can press it and photograph the form first.
        ...(step.reason === "FINAL_REVIEW" && step.submit && d.storage
          ? { metadata: codeStep ? { [SECURITY_CODE_KEY]: true } : { [CAN_SUBMIT_KEY]: true, ...(noButton ? { [SUBMIT_BUTTON_KEY]: noButton } : {}) } }
          : {}),
      });
      current = "AWAITING_HUMAN";
      changedBefore ||= formChanged;
      formChanged = false;
      userActed = false;
      timeline.step("WAITING_FOR_YOU", { label: step.reason, counts: tallyEntries(report.entries()), snapshotKey: handoffShot });
      everAwaited = true;
      const tellUser = async () => {
        told = true;
        if (codeStep) return notify(securityCodeMessage(pushRef, app.fastLane));
        if (step.reason === "UNKNOWN_FIELD" && (await deckTells())) return;
        if (step.reason === "FINAL_REVIEW" && app.approvedAt && isProven(proofNow)) {
          const keys = readKeyring();
          const compared = await getRunReport(d.db, app.userId, id, keys)
            .then((now) => compareWithSeen(d.db, app.userId, id, now, keys))
            .catch(() => null);
          // Not comparable: the usual words, which ask for a look.
          return notify(compared ? refilledMessage(pushRef, compared.changes.length) : readyMessage(pushRef, app.fastLane));
        }
        if (step.reason === "FINAL_REVIEW" && app.autoReturn && isProven(proofNow)) {
          // One "Ready to submit" per application, however often it comes back.
          const first = await d.db
            .update(applications)
            .set({ readyPushedAt: new Date() })
            .where(and(eq(applications.id, id), isNull(applications.readyPushedAt)))
            .returning({ id: applications.id })
            .catch(() => []);
          if (first.length === 0) return;
        }
        notify(
          step.reason === "FINAL_REVIEW" ? (isProven(proofNow) ? readyMessage(pushRef, app.fastLane) : uncheckedMessage(pushRef))
          : isWorkdayFinishDetail(step.detail) ? (step.account ? finishAccountMessage(pushRef) : finishWorkdayMessage(pushRef))
          : needsYouMessage(pushRef, step.reason === "UNKNOWN_FIELD" && answerableHere(report.entries())),
        );
      };
      /** The step appeared while the user drives (or after their tap): said once, on the page and the phone. */
      const noteSecurityCode = async (at: PageLike) => {
        if (codeStep || !(await securityCodeShowing(at, step.submit?.ats))) return;
        codeStep = true;
        reprove = null;
        await dropProof();
        gateNotes = [...gateNotes, SECURITY_CODE_MESSAGE];
        await d.db
          .insert(applicationEvents)
          .values({ applicationId: id, fromStatus: "AWAITING_HUMAN", toStatus: "AWAITING_HUMAN", actor: "WORKER", message: SECURITY_CODE_MESSAGE, metadata: { [SECURITY_CODE_KEY]: true } })
          .catch(() => log.warn("could not record the security code step"));
        notify(securityCodeMessage(pushRef, true));
      };
      if (step.reason === "FINAL_REVIEW") watchCode = noteSecurityCode;
      // With the inbox looking, the phone is only told if it finds nothing; with a box agreed to, only if it stays.
      if (!mailAsk && !grant) await tellUser();

      // "I'm done" on the page to review with no confirmation there: nothing is handed back. The same wait goes on,
      // with one note of what is missing (written again only when that changes).
      let lastNote = "";
      const onResume = async (): Promise<boolean> => {
        await untilAborted(rechecks.now(), ac.signal);
        if (await untilAborted(step.isResolved(page).catch(() => false), ac.signal)) return true;
        activeAt = Date.now();
        userAwaited = true;
        userActed = true;
        await report.learn();
        await keepAnswers(step.reason);
        if (watchCode) await untilAborted(watchCode(page), ac.signal);
        // The code is what is left: that is all there is to say.
        if (codeStep) return false;
        if (reprove) await untilAborted(reprove(page), ac.signal);
        const empty = d.filler.recheck && lastFields.length > 0
          ? [...new Set(lastFields.filter((f) => f.required && !f.filled).map((f) => reportLabelKey(f.label)))]
          : neededLabels(report.entries());
        const errors = await untilAborted(withTimeout(showsErrors(page), RECHECK_TIMEOUT_MS, "error read"), ac.signal)
          .catch(() => (ac.signal.throwIfAborted(), false));
        const message = [
          NOT_SUBMITTED,
          step.submit && storage && !noButton ? "Press the site's own Submit button, or tap Submit here." : "Press the site's own Submit button.",
          empty.length > 0 ? `Still empty: ${empty.slice(0, 10).join("; ")}.` : "",
          errors ? "The page is showing an error." : "",
        ].filter(Boolean).join(" ").slice(0, 1500);
        if (message !== lastNote) {
          lastNote = message;
          await d.db
            .insert(applicationEvents)
            .values({ applicationId: id, fromStatus: "AWAITING_HUMAN", toStatus: "AWAITING_HUMAN", actor: "WORKER", message, metadata: { notSubmitted: true } })
            .catch(() => log.warn("could not record the not-submitted note"));
        }
        return false;
      };

      const onSwapResume = async (tailoredResumeId: string) => {
        activeAt = Date.now();
        formChanged = true;
        let swapped: { file: FileUpload; key: string } | null = null;
        await swapResume({
          db: d.db, userId: app.userId, applicationId: id, tailoredResumeId, company: app.company,
          loadResume: async (key) => {
            const file = await d.loadResume(key);
            swapped = file && { file: named(file), key };
            return file && named(file);
          },
          ...(step.replaceResume ? { replace: step.replaceResume } : {}), report, signal: ac.signal, log,
        });
        const state = await getTailoringState(d.db, app.userId, id).catch(() => null);
        if (state?.resumeUsed === "SWAPPED") {
          tailoredOnForm = tailoredResumeId;
          // A later page that asks again gets the resume the user chose, and says which one it is.
          const now = swapped as { file: FileUpload; key: string } | null;
          if (now) {
            profile.resume = now.file;
            resumeSource = { key: now.key, tailored: true };
          }
          timeline.step("RESUME_UPLOADED", { label: "Resume" });
        }
        if (reprove) await untilAborted(reprove(page), ac.signal);
      };
      // The user approved a cover letter while we wait (cover-letter-set.ts).
      const onSetCoverLetter = async (request: Extract<RunSignal, { kind: "SET_COVER_LETTER" }>) => {
        activeAt = Date.now();
        const result = await untilAborted(
          setCoverLetterForUser({
            db: d.db, redis: d.redis, userId: app.userId, applicationId: id, attempt, request, report, signal: ac.signal, log,
            ...(step.setCoverLetter ? { set: step.setCoverLetter } : {}),
          }),
          ac.signal,
        );
        if (result === "SET") {
          formChanged = true;
          if (reprove) await untilAborted(reprove(page), ac.signal);
        }
      };
      // Inline fixes: the user answered one field in the review panel (field-fix.ts).
      const onFillField = async (request: Extract<RunSignal, { kind: "FILL_FIELD" }>) => {
        activeAt = Date.now();
        const result = await untilAborted(
          fillFieldForUser({
            db: d.db, redis: d.redis, userId: app.userId, applicationId: id, attempt, request, report, signal: ac.signal, log, keyring: readKeyring(),
            ...(step.fillField ? { fill: step.fillField } : {}),
          }),
          ac.signal,
        );
        if (result === "FILLED") {
          formChanged = true;
          fixedValues.set(reportLabelKey(request.label), request.values);
          if (reprove) await untilAborted(reprove(page), ac.signal);
          await checkpoint();
        }
        // An answer can switch a greyed-out button on: look again.
        if (result === "FILLED" && noButton && submitAts) {
          const now = await untilAborted(checkSubmitButton({ page, ats: submitAts, signal: ac.signal, log: autoLog }), ac.signal);
          await d.db
            .insert(applicationEvents)
            .values({ applicationId: id, fromStatus: "AWAITING_HUMAN", toStatus: "AWAITING_HUMAN", actor: "WORKER", metadata: { [SUBMIT_BUTTON_KEY]: now ?? "ok" } })
            .catch(() => log.warn("could not record the submit button state"));
        }
        if (result === "FILLED" || result === "FAILED") {
          timeline.step(result === "FILLED" ? "FIELD_FILLED" : "WAITING_FOR_YOU", { label: request.label, counts: tallyEntries(report.entries()), acted: true });
        }
        // Answered from the deck, and that was the last one: the run goes on without another tap.
        if (result === "FILLED" && request.resume && step.reason === "UNKNOWN_FIELD" && neededLabels(report.entries()).length === 0) {
          await sendRunSignal(d.redis, id, { kind: "RESUME", attempt, actor: "USER", userId: app.userId, at: new Date().toISOString() })
            .catch(() => log.warn("could not resume after the last answer"));
        }
      };

      // Previous / Next in the live view: scroll to one field and say where it is (field-focus.ts).
      const onFocusField = async (request: Extract<RunSignal, { kind: "FOCUS_FIELD" }>) => {
        activeAt = Date.now();
        await untilAborted(
          focusFieldForUser({
            db: d.db, redis: d.redis, userId: app.userId, applicationId: id, attempt, request, entries: report.entries(), log,
            ...(step.focusField ? { focus: step.focusField } : {}),
          }),
          ac.signal,
        );
      };

      // "Submit" on the ready page: the user's own click, made for them (submit-now.ts).
      const storage = d.storage;
      const target = step.reason === "FINAL_REVIEW" ? step.submit : undefined;
      const onSubmitNow = async (request: Extract<RunSignal, { kind: "SUBMIT_NOW" }>): Promise<boolean> => {
        activeAt = Date.now();
        const result = await untilAborted(
          submitForUser({
            db: d.db, redis: d.redis, userId: app.userId, applicationId: id, attempt, request, log,
            ...(d.quietWaitMs !== undefined ? { quietWaitMs: d.quietWaitMs } : {}),
            ...(storage && target
              ? {
                  submit: async () => {
                    // Fold in what the form holds now before judging what is left.
                    await rechecks.now();
                    // And look over the whole form once more: a press needs a current, full proof.
                    if (watchCode) await watchCode(page);
                    if (reprove) await reprove(page);
                    return userSubmit({
                      proven: isProven(proofNow),
                      db: d.db, storage, userId: app.userId, applicationId: id, attempt, company: app.company, jobUrl: app.jobUrl,
                      page, target, isConfirmed: step.isResolved, entries: report.entries(), signal: ac.signal, log: autoLog,
                      onPressed: () => { pressedSubmit = true; userActed = true; },
                      onConfirmed: () => { userConfirmed = true; },
                      ...(d.confirmTimeoutMs !== undefined ? { confirmTimeoutMs: d.confirmTimeoutMs } : {}),
                    });
                  },
                }
              : {}),
          }),
          ac.signal,
        );
        if (result?.kind === "UNCONFIRMED") userClaimId = result.claimId || null;
        if (watchCode && result && result.kind !== "SUBMITTED") await untilAborted(watchCode(page), ac.signal);
        activeAt = Date.now();
        return result?.kind === "SUBMITTED";
      };

      // A swap approved just as the previous wait ended (other old signals stay ignored).
      const missed = parseSignalEntries((await d.redis.xrange(key, `(${swapCursor}`, startId)) as Array<[string, string[]]>);
      for (const s of missed.signals) {
        if (s.kind === "SWAP_RESUME" && s.attempt === attempt) await untilAborted(onSwapResume(s.tailoredResumeId), ac.signal);
        if (s.kind === "SET_COVER_LETTER" && s.attempt === attempt) await onSetCoverLetter(s);
      }
      swapCursor = startId;

      const hold = await getHoldSettings(d.db, app.userId);
      activeAt = Date.now();
      formSeen = undefined;
      const rechecks = startRechecks(page);
      const droveSince = (from: number) =>
        d.redis.get(controlInputKey(id)).then((at) => Number(at) > from, () => true);
      // AWAITING_HUMAN -> AWAITING_HUMAN: the same handoff, with new words.
      const mailNote = async (mailLookup: string, words: string) => {
        await d.db
          .insert(applicationEvents)
          .values({
            applicationId: id, fromStatus: "AWAITING_HUMAN", toStatus: "AWAITING_HUMAN", actor: "WORKER",
            message: [words, ownDetail].filter(Boolean).join(" "),
            metadata: { mailLookup, ...(step.workday ? { workdayTenant: step.workday.tenantHost } : {}) },
          })
          .catch(() => log.warn("could not record what the inbox did"));
      };
      let parkAfterLook = false;
      inboxWatch = mailAsk && inbox
        ? watchInbox({
            inbox, request: mailAsk, signal: ac.signal,
            userBusy: async () => formChanged || (await droveSince(waitFrom)),
            yielded: async () => {
              await mailNote("STOPPED", MAIL_WORDS.yours);
              await tellUser();
            },
            gaveUp: async (looked) => {
              await mailNote(looked.outcome, gaveUpWords(looked));
              activeAt = Date.now();
              parkAfterLook = await parksNow();
              if (!parkAfterLook) await tellUser();
            },
          })
        : null;
      const watch = inboxWatch;
      // The box the user agreed to while it was closed: ticked only if its wording is the same, to the letter.
      let consented = false;
      if (grant) {
        const given = grant;
        const entry = report.entries().find((e) => e.label === given.label);
        if (entry && step.fillField && consentTick(entry, report.entries())?.wording === given.wording) {
          grant = null;
          await onFillField({ kind: "FILL_FIELD", label: entry.label, fieldKind: "checkbox", values: [CONSENT_VALUE], attempt, actor: "USER", userId: app.userId, at: new Date().toISOString() });
          consented = step.reason === "UNKNOWN_FIELD" && neededLabels(report.entries()).length === 0;
        }
      }
      if (!mailAsk && !consented && !told) await tellUser();
      const waitStartedAt = Date.now();
      let cannotPark = false;
      /** The one rule for giving the browser up (domain/hold-policy.ts). */
      const holdOver = async () => {
        const [control, viewer] = await Promise.all([d.redis.get(controlInputKey(id)), d.redis.get(viewerKey(id))]);
        if (control !== null) hadControl = true;
        return shouldPark({
          now: Date.now(), waitStartedAt, activeAt: Math.max(activeAt, Number(control) || 0),
          viewerSeenAt: viewer === null ? null : Number(viewer), busy: watch?.searching() === true,
          attended: app.fastLane || openedByUser,
          // Only the finished form is worth holding: one with a question goes back to the others.
          approved: app.approvedAt !== null && step.reason === "FINAL_REVIEW",
          // Without the key nothing typed could be kept, so the form stays open as long as presence would hold it.
          keepOpenSeconds: readKeyring() ? hold.keepOpenSeconds : hold.parkAfterMinutes * 60,
          parkAfterMinutes: hold.parkAfterMinutes, ...(d.holdSecondMs !== undefined ? { secondMs: d.holdSecondMs } : {}),
        });
      };
      const res = consented ? "RESOLVED" : await untilAborted(
        waitForHuman({
          readSignals: async (lastId, blockMs) => {
            const read = await readSignals(blocking, lastId, blockMs);
            swapCursor = read.lastId;
            return read;
          },
          ...(step.reason === "FINAL_REVIEW" ? { onResume } : {}),
          onSwapResume,
          onSetCoverLetter,
          onFillField,
          onFocusField,
          onSubmitNow,
          ...(step.workday || step.account
            ? {
                onAccountChoice: (c: { kind: "CREATE_ACCOUNT" | "USE_SAVED_ACCOUNT"; tenantHost: string; userId: string }) => {
                  const card = step.workday ? { host: step.workday.tenantHost, choose: step.workday.choose } : step.account;
                  if (c.userId !== app.userId || !card || c.tenantHost !== card.host) return false;
                  card.choose(c.kind);
                  return true;
                },
              }
            : {}),
          ...(watch ? { mail: () => watch.found() } : {}),
          release: async () => {
            if (d.drain?.draining() && drainAction("AWAITING_HUMAN") === "PARK") return parkForRestart(page, step.reason, true);
            // The look is bounded; a form is not parked in the middle of it.
            if (watch?.searching()) return false;
            // Closing the browser would waste the emailed code: it stays open while the user fetches it.
            if (codeStep) return false;
            if (parkAfterLook) return park(page, step.reason, userAwaited || mailUsed);
            if (cannotPark || pressedSubmit || !(await holdOver())) return false;
            // One fresh look, so typing since the last read counts.
            await rechecks.now();
            if (!(await holdOver())) return false;
            cannotPark = !(await park(page, step.reason, userAwaited || userActed || formChanged || changedBefore || hadControl));
            return !cannotPark;
          },
          isResolved: step.isResolved, page, attempt, timeoutMs: d.env.HUMAN_WAIT_TIMEOUT_MS, signal: ac.signal, startId,
        }),
        ac.signal,
      ).finally(() => {
        rechecks.stop();
        watch?.stop();
      });
      if (consented) {
        rechecks.stop();
        watch?.stop();
      }
      if (res === "CANCEL") abortWith("CANCELLED", "Cancelled by user");
      ac.signal.throwIfAborted();
      if (res === "SUBMITTED") {
        outcome = { to: "SUBMITTED" };
        break;
      }
      if (res === "RELEASED") {
        outcome = { to: "FAILED", code: "PREPARED", reason: PREPARED_MESSAGE };
        break;
      }
      if (res === "TIMEOUT") {
        // The user is away: keep the work as a prepared application instead of losing it.
        if (await untilAborted(park(page, step.reason, true), ac.signal)) {
          outcome = { to: "FAILED", code: "PREPARED", reason: PREPARED_MESSAGE };
          break;
        }
        throw new RunAbort("HUMAN_TIMEOUT", "Timed out waiting for a human");
      }
      if (res === "ABORTED") ac.signal.throwIfAborted();
      // "I'm done, resume" (or the page resolving) gets one fresh look before automation carries on.
      await untilAborted(rechecks.now(), ac.signal);
      const byMail = res === "MAIL";
      if (byMail) {
        mailUsed = true;
      } else {
        userAwaited = true;
        await report.learn();
        userActed = true;
      }
      timeline.step("RESUMED", { counts: tallyEntries(report.entries()), acted: !byMail });

      // What the user typed just before resuming counts as theirs from here on.
      if ((await d.redis.get(controlInputKey(id)).catch(() => "unknown")) !== null) hadControl = true;
      // Automation carries on: what was checked is about to change.
      reprove = null;
      await dropProof();
      await transitionApplication(d.db, {
        id, from: "AWAITING_HUMAN", to: "RUNNING", actor: "WORKER", expectedAttempt: attempt, onCommitted: publish,
        metadata: { resumedBy: res },
      });
      current = "RUNNING";
      clock.start();
    }
  } catch (e) {
    const reason = ac.signal.aborted ? ac.signal.reason : e;
    thrown = reason;
    if (reason instanceof RunAbort) outcome = { to: "FAILED", code: reason.code, reason: reason.message };
    else outcome = { to: "FAILED", code: "AUTOMATION_ERROR", reason: reason instanceof Error ? reason.message : String(reason) };
    log.warn({ code: (outcome as { code?: string }).code }, "run failed");
    // Only an error while the filler was working counts against the site, and never one of our own making.
    if (current === "RUNNING" && outcome.to === "FAILED" && !(reason instanceof RunAbort && reason.final) && !endedOutside) {
      broke = { code: outcome.code, transient: classifyRunFailure(outcome.code, outcome.reason).transient };
    }
  } finally {
    stopWatcher();
    inboxWatch?.stop();
    clock.pause();
    // A confirmed submission stands, whatever was thrown after it.
    if (autoConfirmed || userConfirmed) outcome = { to: "SUBMITTED" };
    // Parked for a restart, then stopped (not cancelled): it ends as prepared.
    else if (drainParked && outcome.to === "FAILED" && outcome.code === "WORKER_SHUTDOWN") {
      outcome = { to: "FAILED", code: "PREPARED", reason: PREPARED_MESSAGE };
    }
    // Confirmed only later (the user solved what was in the way): the evidence should say so.
    else if (outcome.to === "SUBMITTED" && userClaimId) {
      await recordSubmitOutcome(d.db, app.userId, userClaimId, { confirmed: true, afterKey: null }).catch(() => log.warn("could not record the confirmation"));
    }
    // Not awaited: a generator stuck inside a step would never answer.
    if (steps) void steps.return(undefined).catch((e: unknown) => log.debug({ err: e }, "filler did not close cleanly"));

    // A confirmation is on screen only now; the runner is still up.
    if (outcome.to === "SUBMITTED" && pageRef && !ac.signal.aborted) submittedShot = await timeline.snapshot(pageRef);

    // Transient failures (network, runner start) are re-queued automatically, but never once a human has been involved
    // in this attempt, and never once Submit was pressed automatically (now or in an earlier attempt: the database
    // refuses that too), so a re-run cannot double-submit.
    let requeue: { note: string; metadata: Record<string, unknown>; payload: typeof payload; delayMs: number } | undefined;
    if (outcome.to === "FAILED" && !pressedSubmit) {
      // An earlier attempt's press counts too; unreadable means "do not retry".
      pressedSubmit = await getAutoSubmitAttempt(d.db, id).then((a) => a !== null, () => true);
    }
    await settleCheckpoints();
    // "Never lose" (domain/recovery.ts): a lost run starts again from its checkpoint, then is kept as prepared. It never
    // ends as a plain failure with the work thrown away, and none of this applies once Submit may have been pressed.
    const final = thrown instanceof RunAbort && thrown.final;
    // A group's test whose form cannot be worked: said at once, and not tried again for the same result.
    let testFailed = false;
    if (testTurn && outcome.to === "FAILED" && canaryResultAtEnd({ submitted: false, code: outcome.code, reason: outcome.reason }) === "failed") {
      testFailed = true;
      await judge("failed");
    }
    if (thrown !== undefined && outcome.to === "FAILED" && outcome.code !== "CANCELLED" && !endedOutside && !final) {
      await report.learn();
      const worked = userAwaited || changedBefore || formChanged || prior?.humanTouched === true;
      if (worked && waitingFor) await keepAnswers(waitingFor);
      const filled = report.entries().some((e) => e.outcome === "FILLED" || e.outcome === "AI_FILLED" || e.outcome === "AI_DRAFT");
      const cls = classifyRunFailure(outcome.code, outcome.reason);
      // A network blip before anyone was involved is still just tried again.
      const retried = cls.transient && !everAwaited && autoRetries < MAX_AUTO_RETRIES && !ac.signal.aborted;
      if (!pressedSubmit && !retried && !drainRequeue && outcome.code !== "PREPARED" && outcome.code !== "HUMAN_TIMEOUT") {
        // The user had the controls on the page to review: they may have pressed the site's own button.
        const maybePressed = waitingFor === "FINAL_REVIEW" && (hadControl || formChanged);
        // Out of network or runner retries already: not started yet again.
        const spent = cls.transient && !everAwaited;
        // A run that was waiting for the user has nothing to do until they come: it is kept, not started again.
        const startAgain =
          RECOVERABLE.has(outcome.code) && !(thrown instanceof HandoffCapError) && current === "RUNNING" && !maybePressed && !spent && !testFailed;
        const keep = RECOVERABLE.has(outcome.code) && !spent && (startAgain || current === "AWAITING_HUMAN" || testFailed);
        const again = startAgain ? await recoveryDelayMs(d.db, id).catch(() => null) : null;
        if (again && (await d.redis.exists(cancelRequestKey(id, attempt))) === 0) {
          await checkpoint();
          requeue = { note: recoveryNote(again.n), metadata: { recovery: outcome.code }, payload, delayMs: again.delayMs };
        } else if (keep || maybePressed || ((worked || thrown instanceof HandoffCapError) && (filled || prior !== null))) {
          const notes = gateNotes;
          gateNotes = [maybePressed ? MAYBE_PRESSED_NOTE : KEPT_NOTE];
          // Already prepared on an earlier park, and never on a page this time: that row still holds the answers.
          if (await park(undefined, waitingFor ?? "UNKNOWN_FIELD", worked || maybePressed)) {
            log.warn({ code: outcome.code }, "run failed; kept as prepared");
            outcome = { to: "FAILED", code: "PREPARED", reason: PREPARED_MESSAGE };
          } else {
            gateNotes = notes;
          }
        }
      }
    }
    if (outcome.to === "FAILED" && !requeue) {
      const cls = classifyRunFailure(outcome.code, outcome.reason);
      const tries = autoRetries + 1;
      const canRetry = cls.transient && !everAwaited && !pressedSubmit && autoRetries < MAX_AUTO_RETRIES && !ac.signal.aborted;
      const restart = drainRequeue && outcome.code === "WORKER_SHUTDOWN" && !pressedSubmit && (!everAwaited || readKeyring() !== null);
      // A cancel the watcher has not seen yet must not be undone by an automatic re-queue.
      if ((canRetry || restart) && (await d.redis.exists(cancelRequestKey(id, attempt))) === 1) {
        outcome = { to: "FAILED", code: "CANCELLED", reason: "Cancelled by user" };
      } else if (restart) {
        await checkpoint();
        const note = "Paused for an update; queued again automatically";
        requeue = { note, metadata: { event: "WORKER_RESTART_REQUEUED" }, payload: { ...payload, restartRequeued: true }, delayMs: RESTART_REQUEUE_DELAY_MS };
        outcome = { to: "FAILED", code: "WORKER_SHUTDOWN", reason: note };
      } else if (canRetry) {
        const note = `Transient ${cls.code}; retrying automatically (try ${tries} of ${MAX_AUTO_RETRIES + 1})`;
        requeue = { note, metadata: { autoRetry: tries }, payload: { ...payload, autoRetries: tries }, delayMs: retryDelayMs(autoRetries) };
        outcome = { to: "FAILED", code: cls.code, reason: toSingleLineReason(`${note}: ${outcome.reason}`) };
      } else if (cls.code === "NETWORK_ERROR") {
        const netCode = /net::(ERR_[A-Z_]+)/.exec(outcome.reason)?.[1];
        outcome = { to: "FAILED", code: "NETWORK_ERROR", reason: `${networkFailureMessage(tries)}${netCode ? ` Last error: ${netCode}.` : ""}` };
      } else if (cls.code === "CONTAINER_START_FAILED") {
        outcome = { to: "FAILED", code: cls.code, reason: outcome.reason };
      }
    }
    await judge(canaryResultAtEnd({ submitted: outcome.to === "SUBMITTED", ...(outcome.to === "FAILED" ? { code: outcome.code, reason: outcome.reason } : {}) }));
    await report.flush();
    // `current` is AWAITING_HUMAN when this step closes a wait (timeout, park, cancel).
    timeline.step(outcome.to === "SUBMITTED" ? "SUBMITTED" : outcome.code === "PREPARED" ? "PARKED" : "FAILED", {
      counts: tallyEntries(report.entries()),
      ...(outcome.to === "FAILED" && outcome.code !== "PREPARED" ? { label: outcome.code } : {}),
      ...(current === "AWAITING_HUMAN" ? { acted: userActed || formChanged } : {}),
      snapshotKey: submittedShot,
    });
    await timeline.close();
    // Not waited for, and never able to fail the run.
    if (d.readiness) {
      const entries = report.entries();
      const verdict = classifyAttempt({
        submitted: outcome.to === "SUBMITTED",
        failureCode: outcome.to === "FAILED" ? outcome.code : null,
        broke: broke?.code ?? null,
        transient: broke?.transient ?? false,
        reason: waitingFor ?? null,
        reasonCode: handoffCode ?? null,
        proven: isProven(proofNow),
        noButton: noSubmitButton,
        filled: entries.filter((e) => e.outcome === "FILLED" || e.outcome === "AI_FILLED" || e.outcome === "AI_DRAFT").length,
        requiredFailed: entries.filter((e) => e.required && e.outcome === "FAILED").length,
      });
      if (verdict) {
        void recordSiteOutcome(d.db, { userId: app.userId, applicationId: id, attempt, url: app.jobUrl, ...verdict }, d.now?.() ?? new Date())
          .catch(() => log.warn("could not record how the site went"));
      }
    }
    let recorded = false;
    try {
      if (outcome.to === "SUBMITTED") {
        await transitionApplication(d.db, {
          id, from: current, to: "SUBMITTED", actor: userConfirmed ? "USER" : "WORKER", expectedAttempt: attempt, onCommitted: publish,
          ...(autoConfirmed ? { message: "Submitted automatically" } : {}),
          ...(userConfirmed ? { message: "Submitted by you from the ready page" } : {}),
        });
        if (autoConfirmed) notify(submittedMessage(pushRef));
      } else {
        await transitionApplication(d.db, {
          id, from: current, to: "FAILED", actor: ac.signal.reason instanceof RunAbort && ac.signal.reason.code === "CANCELLED" ? "USER" : "WORKER",
          failureCode: outcome.code, failureReason: outcome.reason, expectedAttempt: attempt, onCommitted: publish,
          ...(outcome.code === "PREPARED" && handoffTenant ? { metadata: { workdayTenant: handoffTenant } } : {}),
        });
      }
      recorded = true;
      // What was sent is kept now, while the resume file and the post read in this run are at hand. The sweep is the backstop.
      if (outcome.to === "SUBMITTED" && d.storage) {
        await recordSent(d.db, d.storage, readKeyring(), app.userId, id, sentPosting).catch((e: unknown) =>
          log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not keep what was sent"));
      }
      if (outcome.to === "FAILED" && outcome.code === "CANCELLED") {
        await d.db.delete(preparedApplications).where(and(eq(preparedApplications.applicationId, id), eq(preparedApplications.checkpoint, true)));
      }
    } catch (e) {
      requeue = undefined;
      // Already moved on (cancelled by the web app, failed by the reaper): that record stands.
      if (e instanceof TransitionConflictError) log.info({ to: outcome.to }, "final status was already recorded elsewhere");
      else log.error({ err: e }, "could not record final status; reconciler will clean up");
    }
    await hardAborted;
    await closeBrowser();
    if (containerId) {
      await withTimeout(d.docker.stopAndRemove(containerId), 2 * TEARDOWN_TIMEOUT_MS, "container teardown")
        .catch((e: unknown) => log.error({ err: e }, "container teardown failed"));
    }
    // After teardown, so "Open & finish" does not meet the old runner.
    if (outcome.to === "FAILED" && outcome.code === "PREPARED") {
      const ready = await announcePrepared(d.db, app.userId).catch((e: unknown) => {
        log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not announce a prepared application");
        return 0;
      });
      // Waited on: say this one is ready, and open it. Others get the count. A restart sends one push per user instead.
      // Told at the handoff already: parking it is not news.
      if (!drainParked && !told && app.fastLane && parkedForReview) notify(isProven(proofNow) ? readyMessage(pushRef, true) : uncheckedMessage(pushRef));
      else if (!drainParked && !told && ready > 0 && !(waitingFor === "UNKNOWN_FIELD" && (await deckTells()))) notify(preparedMessage(ready));
      if (recorded) await absorbAnswers();
    }
    clearInterval(heartbeat);
    await d.redis.del(heartbeatKey(id)).catch((e: unknown) => log.warn({ err: e }, "could not clear the heartbeat"));
    blocking.disconnect();
    d.active.delete(id);

    // Re-queue only after teardown, so the next try never meets the old container (the name is fixed per application).
    let requeued = false;
    if (requeue) {
      try {
        const next = await transitionApplication(d.db, {
          id, from: "FAILED", to: "QUEUED", actor: "SYSTEM", message: requeue.note, metadata: requeue.metadata, onCommitted: publish,
        });
        await job.updateData({ ...requeue.payload, attempt: next.attemptCount });
        await job.moveToDelayed(Date.now() + requeue.delayMs, token);
        delayRun = true;
        requeued = true;
        log.warn({ ...requeue.metadata, delayMs: requeue.delayMs }, "run re-queued");
      } catch (e) {
        log.error({ err: e }, "could not finish re-queueing; the reaper or the user retry will pick it up");
      }
    }
    // Answered while it was closing: straight back, under the same job.
    if (recorded && outcome.to === "FAILED" && outcome.code === "PREPARED" && !d.drain?.draining()) {
      const back = await maybeReturn(d.db, app.userId, id, readKeyring()).catch(() => null);
      if (back) {
        await job.updateData({ applicationId: id, attempt: back.attemptCount, autoRetries: 0 });
        await job.moveToDelayed(Date.now(), token);
        delayRun = true;
        publish({ id, status: "QUEUED", attemptCount: back.attemptCount });
      }
    }
    joined?.leave(
      drainParked && recorded && outcome.to === "FAILED" && outcome.code === "PREPARED" ? "parked" : drainRequeue && requeued ? "requeued" : "done",
    );
  }
  if (delayRun) throw new DelayedError();
}

/** Called on SIGTERM/SIGINT: abort every active run so it fails as WORKER_SHUTDOWN and tears down. */
export function abortAllRuns(active: Map<string, AbortController>) {
  for (const ac of active.values()) ac.abort(new RunAbort("WORKER_SHUTDOWN", "Worker is shutting down"));
}
