import { Queue } from "bullmq";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import { applications } from "@/db/schema";
import type { Db } from "@/db/application-transitions";
import { estimateByUrl } from "@/db/closing-soon";
import { speedForApplications } from "@/db/outcomes";
import { queuePriority } from "@/domain/fast-lane";
import { signalsStreamKey } from "@/lib/redis";
import { QUEUE_APPLICATION_RUN, QUEUE_JOB_FEED, QUEUE_JOB_SYNC, QUEUE_OUTREACH_SEND, QUEUE_REFERRAL_DRAFT, QUEUE_RESUME_TAILOR, QUEUE_XRAY, BULLET_REWRITE_JOB, STARTUP_DISCOVERY_JOB } from "./names";
import { applicationRunPayload, bulletRewritePayload, type BulletRewritePayload, jobSyncPayload, outreachSendPayload, referralDraftPayload, resumeTailorPayload, xrayPayload } from "./payloads";
import { runSignal, SIGNAL_STREAM_MAXLEN, SIGNAL_STREAM_TTL_SECONDS, type RunSignal } from "./signals";

export function createRunQueue(connection: Redis) {
  return new Queue(QUEUE_APPLICATION_RUN, { connection });
}

/**
 * jobId = application id so a job can never be enqueued twice concurrently.
 * attempts: 5 with exponential backoff (15 s base) is ONLY for the worker's pre-claim egress preflight: the application is
 * still QUEUED when that throws. After the claim the processor never throws (it records the outcome itself) and re-queues
 * transient failures on its own, so a started run is never replayed by BullMQ. Jobs are removed on finish so a user retry
 * can re-enqueue.
 */
export const RUN_JOB_ATTEMPTS = 5;
export const RUN_JOB_BACKOFF_MS = 15_000;
export async function enqueueApplicationRun(queue: Queue, db: Db, applicationId: string, attempt: number, delayMs = 0) {
  const payload = applicationRunPayload.parse({ applicationId, attempt });
  const [app] = await db.select({ userId: applications.userId, fastLane: applications.fastLane, url: applications.jobUrlNormalized, returnUrgentUntil: applications.returnUrgentUntil }).from(applications).where(eq(applications.id, applicationId));
  const urgency = app && !app.fastLane ? (await estimateByUrl(db, [app.url], new Date())).get(app.url)?.urgency ?? null : null;
  const movesFast = app && !app.fastLane ? (await speedForApplications(db, app.userId, [applicationId])).get(applicationId)?.speed === "fast" : false;
  const job = await queue.add("run", payload, {
    jobId: applicationId,
    priority: queuePriority({ fastLane: app?.fastLane ?? false, returnUrgentUntil: app?.returnUrgentUntil ?? null }, new Date(), urgency, movesFast),
    ...(delayMs > 0 ? { delay: delayMs } : {}),
    attempts: RUN_JOB_ATTEMPTS,
    backoff: { type: "exponential", delay: RUN_JOB_BACKOFF_MS },
    removeOnComplete: true,
    removeOnFail: true,
  });
  await db.update(applications).set({ bullmqJobId: job.id ?? applicationId }).where(eq(applications.id, applicationId));
  return job;
}

/** Enqueue a run the overnight mode released; a job already sleeping on the hold is woken instead. */
export async function enqueueOrWakeRun(queue: Queue, db: Db, applicationId: string, attempt: number) {
  const existing = await queue.getJob(applicationId);
  if (!existing) return void (await enqueueApplicationRun(queue, db, applicationId, attempt));
  // Promote fails if the job stopped being delayed meanwhile: then it is already on its way.
  if (await existing.isDelayed()) await existing.promote().catch(() => {});
}

export async function sendRunSignal(redis: Redis, applicationId: string, signal: RunSignal) {
  const parsed = runSignal.parse(signal);
  const key = signalsStreamKey(applicationId);
  await redis.xadd(key, "MAXLEN", "~", SIGNAL_STREAM_MAXLEN, "*", "data", JSON.stringify(parsed));
  await redis.expire(key, SIGNAL_STREAM_TTL_SECONDS);
}

export function createOutreachQueue(connection: Redis) {
  return new Queue(QUEUE_OUTREACH_SEND, { connection });
}

/** BullMQ job ids cannot contain ":", so this uses a dash. One job per (draft, approved version). */
export function outreachSendJobId(draftId: string, version: number): string {
  return `${draftId}-v${version}`;
}

/**
 * Queues an approved email. `delayMs` is the undo window: editing or rejecting the draft before it elapses makes the
 * job a no-op (the worker's claim fails). attempts: 1 and removal on finish: a send is never retried automatically.
 */
export async function enqueueOutreachSend(queue: Queue, draftId: string, version: number, delayMs: number) {
  const payload = outreachSendPayload.parse({ draftId, version });
  return queue.add("send", payload, {
    jobId: outreachSendJobId(draftId, version),
    delay: delayMs,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}

export function createJobSyncQueue(connection: Redis) {
  return new Queue(QUEUE_JOB_SYNC, { connection });
}

/** "Refresh now". One job id, so pressing the button repeatedly while a refresh is queued or running adds nothing. */
export async function enqueueJobSyncNow(queue: Queue) {
  return queue.add("sync-now", jobSyncPayload.parse({ force: true }), {
    jobId: "job-sync-now",
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}

/** Read the startup lists again and resolve more boards now. Runs on the job-sync queue; one job id, like sync-now. */
export async function enqueueStartupDiscoveryNow(queue: Queue) {
  return queue.add(STARTUP_DISCOVERY_JOB, jobSyncPayload.parse({ force: true }), {
    jobId: "startup-discovery-now",
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}

export function createResumeTailorQueue(connection: Redis) {
  return new Queue(QUEUE_RESUME_TAILOR, { connection });
}

/** One pending tailoring job per application; asking again while one is queued or running adds nothing. */
export async function enqueueResumeTailor(queue: Queue, userId: string, applicationId: string) {
  return queue.add("tailor", resumeTailorPayload.parse({ userId, applicationId }), {
    jobId: `tailor-${applicationId}`,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}

/** One pending rewrite per bullet. */
export async function enqueueBulletRewrite(queue: Queue, payload: BulletRewritePayload) {
  const data = bulletRewritePayload.parse(payload);
  return queue.add(BULLET_REWRITE_JOB, data, { jobId: `rewrite-${data.rowId}-${data.at.replace(":", "-")}`, attempts: 1, removeOnComplete: true, removeOnFail: true });
}

export function createJobFeedQueue(connection: Redis) {
  return new Queue(QUEUE_JOB_FEED, { connection });
}

/** Poll the watchlist right away (after adding a company). One job id, so repeats add nothing. */
export async function enqueueJobFeedNow(queue: Queue) {
  return queue.add("poll", {}, { jobId: "job-feed-now", attempts: 1, removeOnComplete: true, removeOnFail: true });
}

export function createReferralDraftQueue(connection: Redis) {
  return new Queue(QUEUE_REFERRAL_DRAFT, { connection });
}

/** Asks the worker to replace a template referral ask with a model draft. attempts: 1; the template stays on failure. */
export async function enqueueReferralDraft(queue: Queue, userId: string, referralAskId: string) {
  return queue.add("draft", referralDraftPayload.parse({ userId, referralAskId }), {
    jobId: `referral-${referralAskId}`,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}

export function createXrayQueue(connection: Redis) {
  return new Queue(QUEUE_XRAY, { connection });
}

/** One read per application at a time (jobId), looked at by the worker alone. */
export async function enqueueXrayLook(queue: Queue, applicationId: string) {
  return queue.add("look", xrayPayload.parse({ applicationId }), { jobId: applicationId, attempts: 1, removeOnComplete: true, removeOnFail: true });
}
