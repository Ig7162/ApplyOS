import type { Job, Queue } from "bullmq";
import pino, { type Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import {
  autoApproveTailored,
  getApprovedFileKey,
  getLatestTailored,
  getTailoringState,
  getTailorSubject,
  isTailorAutoUse,
  isTailoringEnabled,
  recordResumeFallbackEvent,
  setTailoringState,
  type TailoredRow,
  type TailorSubject,
} from "@/db/tailored-resumes";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { cleanPostingText, isUsablePosting, jinaReaderUrl, looksLikePosting, postingTargetUrl, realPosting } from "@/domain/job-posting";
import { needsReading } from "@/domain/auto-use-gate";
import { assembleTailored, parseTailorReply, TailorOutputError, type TailoredResume } from "@/domain/resume-tailor";
import { BULLET_MAX_TOKENS, buildBulletMessages, checkRewrite, findBullet, parseBulletReply } from "@/domain/bullet-rewrite";
import { planTailorCall } from "@/domain/tailor-provider";
import { readGeneration, stageValue, type TailorStage } from "@/domain/tailored-card-state";
import { saveProposal, type ProposalStore } from "@/lib/rewrite-proposals";
import type { PostingFetcher } from "@/lib/job-posting-fetcher";
import type { ObjectStorage } from "@/lib/storage";
import { prepareAutoUse, removeOwn, saveNewDraft, type AutoUseCandidate } from "@/lib/tailored-resume-service";
import { enqueueResumeTailor } from "@/queue/enqueue";
import { bulletRewritePayload, resumeTailorPayload } from "@/queue/payloads";
import { untilAborted } from "../abort";
import { INTERACTIVE_MAX_WAIT_MS, type AiRuntime, type AskOptions } from "../ai/session";
import type { ProviderName } from "../ai/providers";
import { loadResumeFile } from "../automation/resume-loader";
import type { FileUpload } from "../automation/types";

export interface TailorDeps {
  db: Db;
  storage: ObjectStorage;
  /** Null = no AI provider configured. */
  ai: AiRuntime | null;
  /** Null = never send job links to the reader service. */
  fetcher: PostingFetcher | null;
  log: Logger;
  signal?: AbortSignal;
  /** Overall limit for one queued draft. */
  timeoutMs?: number;
  /** Longest wait for the reader service; the draft is then written without a posting. */
  fetchTimeoutMs?: number;
  /** Job links that could not be read, and when. Defaults to this process's own. */
  unreadable?: Map<string, number>;
}

/** One model request. A slow provider is dropped for the next one rather than waited on. */
export const TAILOR_CALL_TIMEOUT_MS = 18_000;
export const POSTING_FETCH_TIMEOUT_MS = 6_000;
/** A link that gave nothing is not read again for this long. */
export const POSTING_RETRY_AFTER_MS = 30 * 60_000;
const unreadableLinks = new Map<string, number>();
/** One queued draft, start to finish: the card never shows "Writing" for longer. */
export const TAILOR_JOB_TIMEOUT_MS = 75_000;

/** Durations only, for finding what is slow. Never add anything from the resume, the posting or the prompt. */
export interface TailorTiming {
  queueWaitMs: number;
  postingFetchMs: number;
  modelMs: number;
  lintMs: number;
  pdfMs: number;
  totalMs: number;
  provider: string | null;
}
const newTiming = (queueWaitMs = 0): TailorTiming => ({ queueWaitMs, postingFetchMs: 0, modelMs: 0, lintMs: 0, pdfMs: 0, totalMs: 0, provider: null });
const since = (start: number) => Math.round(performance.now() - start);

type Written = { ok: true; content: TailoredResume } | { ok: false; code: string };

const hasBullets = (s: TailorSubject) => [...s.source.experience, ...s.source.projects].some((e) => e.bullets.length > 0);

/** The candidate facts every tailoring call is made under; never email, phone or EEO answers. */
function sessionFor(ai: AiRuntime, userId: string, subject: TailorSubject) {
  const resume = { schemaVersion: 1 as const, basics: subject.source.basics, work: [], education: [], skills: [], certifications: [], projects: [] };
  const answers = buildCandidateAnswers(resume, {});
  return ai.createSession(userId, buildAiContext({ resume, answers, job: { company: subject.company, title: subject.role } }), knownFacts(answers));
}

/** The model call, shared by the queued draft and the inline run: same provider, caps and sent fields. Stores nothing. */
async function writeTailored(
  d: { ai: AiRuntime; log: Logger },
  input: {
    userId: string;
    applicationId: string;
    subject: TailorSubject;
    posting: string;
    signal: AbortSignal;
    timing: TailorTiming;
    /** Set for a run that is waiting: a retry never sleeps out a rate limit. */
    maxPaceWaitMs?: number;
  },
): Promise<Written> {
  const { userId, applicationId, subject, posting, signal, timing } = input;
  const session = sessionFor(d.ai, userId, subject);
  const { task, prompt } = planTailorCall(subject.source, { company: subject.company, title: subject.role, posting }, session.tokenBudget?.("FAST"));
  const started = performance.now();
  try {
    const other = task === "FAST" ? "WRITE" : "FAST";
    let first: ProviderName | null = null;
    // Unusable output: the same provider once more, then the others.
    for (let attempt = 0; attempt < 3; attempt++) {
      const order = attempt < 2 ? task : other;
      // A retry gets more room: the usual cause of unreadable output is a reply cut off at the limit.
      const maxTokens = attempt === 0 ? prompt.maxTokens : Math.round(prompt.maxTokens * 1.4);
      const options: AskOptions = {
        interactive: true,
        timeoutMs: TAILOR_CALL_TIMEOUT_MS,
        ...(attempt === 1 && first ? { only: first } : {}),
        ...(attempt === 2 && first ? { exclude: first } : {}),
        ...(attempt > 0 && input.maxPaceWaitMs !== undefined ? { maxPaceWaitMs: input.maxPaceWaitMs } : {}),
      };
      const reply = await session.ask(order, prompt.messages, maxTokens, signal, options);
      if (reply.provider) timing.provider = reply.provider;
      if (!reply.ok) {
        if (attempt === 0) return { ok: false, code: `AI_${reply.code}` };
        continue;
      }
      first ??= reply.provider;
      try {
        return { ok: true, content: assembleTailored(subject.source, parseTailorReply(reply.text)) };
      } catch (e) {
        if (!(e instanceof TailorOutputError)) throw e;
        d.log.warn({ applicationId, reason: e.message, provider: reply.provider }, "resume.tailor_bad_reply");
      }
    }
    return { ok: false, code: "INVALID_OUTPUT" };
  } finally {
    timing.modelMs = since(started);
  }
}

/** Writes one DRAFT. Failures are recorded as a short code for the card; prompts and resume text are never logged. */
export async function processResumeTailor(job: Pick<Job, "data"> & { timestamp?: number }, d: TailorDeps): Promise<void> {
  const { userId, applicationId } = resumeTailorPayload.parse(job.data);
  const began = performance.now();
  const now = Date.now();
  const timing = newTiming(job.timestamp ? Math.max(0, now - job.timestamp) : 0);
  const logTiming = () => d.log.info({ applicationId, ...timing, totalMs: timing.queueWaitMs + since(began) }, "resume.tailor_timing");
  const fail = async (code: string) => {
    d.log.warn({ applicationId, code }, "resume.tailor_failed");
    await setTailoringState(d.db, userId, applicationId, { generation: code });
    logTiming();
  };
  const deadline = AbortSignal.timeout(d.timeoutMs ?? TAILOR_JOB_TIMEOUT_MS);
  const signal = d.signal ? AbortSignal.any([d.signal, deadline]) : deadline;
  try {
    const state = await getTailoringState(d.db, userId, applicationId);
    const asked = readGeneration(state?.generation ?? null, now, now);
    const startedMs = (asked.kind === "working" ? asked.startedMs : null) ?? job.timestamp ?? now;
    const stage = (s: TailorStage) => setTailoringState(d.db, userId, applicationId, { generation: stageValue(s, startedMs) });

    const subject = await getTailorSubject(d.db, userId, applicationId);
    if (!subject) return await fail("NO_PROFILE");
    if (!hasBullets(subject)) return await fail("NO_EXPERIENCE");
    if (!d.ai) return await fail("NOT_CONFIGURED");

    // The text a run captured, or the user pasted, is reused: the link is read only when there is none. A sign-in page
    // or an empty shell is not a posting, and without one the draft is still written from the role title.
    let posting = realPosting(state?.postingText, subject.company);
    const unreadable = d.unreadable ?? unreadableLinks;
    const failedAt = unreadable.get(subject.jobUrl);
    if (!posting && d.fetcher && (failedAt === undefined || Date.now() - failedAt >= POSTING_RETRY_AFTER_MS)) {
      const target = postingTargetUrl(subject.jobUrl);
      if (target.ok) {
        await stage("READING");
        const reading = performance.now();
        const limit = AbortSignal.any([signal, AbortSignal.timeout(d.fetchTimeoutMs ?? POSTING_FETCH_TIMEOUT_MS)]);
        try {
          const text = cleanPostingText(await untilAborted(d.fetcher.fetchText(jinaReaderUrl(target.target)), limit));
          if (isUsablePosting(text) && looksLikePosting(text, subject.company)) {
            posting = text;
            await setTailoringState(d.db, userId, applicationId, { postingText: text });
          }
        } catch (e) {
          if (signal.aborted) throw e;
          d.log.warn({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "resume.posting_fetch_failed");
        }
        if (!posting) unreadable.set(subject.jobUrl, Date.now());
        timing.postingFetchMs = since(reading);
      }
    }

    await stage("WRITING");
    const written = await untilAborted(writeTailored({ ai: d.ai, log: d.log }, { userId, applicationId, subject, posting, signal, timing }), signal);
    if (!written.ok) return await fail(written.code);

    await stage("CHECKING");
    const saved = await saveNewDraft(d.db, d.storage, { userId, applicationId, content: written.content, subject, posting });
    Object.assign(timing, saved.timing);
    await setTailoringState(d.db, userId, applicationId, { generation: null });
    d.log.info({ applicationId }, "resume.tailor_drafted");
    logTiming();
  } catch (e) {
    if (deadline.aborted) return await fail("TIMEOUT");
    // The error itself may quote resume text: only its name is logged.
    d.log.error({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "resume.tailor_error");
    await setTailoringState(d.db, userId, applicationId, { generation: "FAILED" });
    logTiming();
  }
}

export interface RewriteDeps {
  db: Db;
  redis: ProposalStore;
  ai: AiRuntime | null;
  log: Logger;
  signal?: AbortSignal;
}

/** Writes a suggestion for one bullet. The draft itself is not touched: the owner accepts or dismisses it. */
export async function processBulletRewrite(job: Pick<Job, "data"> & { timestamp?: number }, d: RewriteDeps): Promise<void> {
  const { userId, applicationId, rowId, at, keyword } = bulletRewritePayload.parse(job.data);
  const began = performance.now();
  const timing = newTiming(job.timestamp ? Math.max(0, Date.now() - job.timestamp) : 0);
  // Checked before anything is stored under this row id.
  const row = await getLatestTailored(d.db, userId, applicationId);
  if (!row || row.id !== rowId) return;
  const fail = (reason: string) => saveProposal(d.redis, rowId, at, { status: "FAILED", at: Date.now(), reason });
  try {
    const subject = await getTailorSubject(d.db, userId, applicationId);
    const found = findBullet(row.content, at);
    if (!subject || !found) return await fail("That bullet changed. Try again.");
    if (!d.ai) return await fail("No AI provider is set up.");
    const posting = realPosting((await getTailoringState(d.db, userId, applicationId))?.postingText, subject.company);
    const messages = buildBulletMessages(subject.source, found, { company: subject.company, title: subject.role, posting }, keyword);
    if (!messages) return await fail("That bullet changed. Try again.");
    const deadline = AbortSignal.timeout(TAILOR_CALL_TIMEOUT_MS);
    const signal = d.signal ? AbortSignal.any([d.signal, deadline]) : deadline;
    const asking = performance.now();
    const reply = await untilAborted(sessionFor(d.ai, userId, subject).ask("FAST", messages, BULLET_MAX_TOKENS, signal, { interactive: true, timeoutMs: 15_000 }), signal);
    timing.modelMs = since(asking);
    timing.provider = reply.provider;
    if (!reply.ok) return await fail(reply.code === "CAP" ? "You have reached today's AI limit." : "The AI service could not be reached. Try again.");
    const text = parseBulletReply(reply.text);
    if (!text) return await fail("The AI's answer could not be used. Try again.");
    const checking = performance.now();
    const check = checkRewrite(row.content, subject.source, posting, at, text, keyword);
    timing.lintMs = since(checking);
    if (!check.ok) return await fail(check.reason);
    await saveProposal(d.redis, rowId, at, { status: "READY", at: Date.now(), text: check.text });
  } catch (e) {
    d.log.warn({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "resume.rewrite_error");
    await fail("The rewrite failed. Try again.").catch(() => {});
  } finally {
    d.log.info({ applicationId, ...timing, totalMs: timing.queueWaitMs + since(began) }, "resume.rewrite_timing");
  }
}

export const DEFAULT_TAILOR_INLINE_TIMEOUT_MS = 60_000;

/** `reason` is a short code: it goes into the application's history and the card, never any content. */
/** `readFirst`: see needsReading (domain/auto-use-gate.ts). Absent is treated as true. */
export type AutoTailorResult = { kind: "TAILORED"; file: FileUpload; readFirst?: boolean } | { kind: "DEFAULT"; reason: string };

/** What an application run needs from tailoring. Only `tailorNow` waits for the model, and only up to its timeout. */
export interface RunTailoring {
  /** The approved tailored PDF for this application, or null to use the original. */
  approvedResume(userId: string, applicationId: string): Promise<FileUpload | null>;
  /** Keeps the captured posting text and, with tailoring on and nothing written yet, queues a draft. */
  captured(userId: string, applicationId: string, posting: string): Promise<void>;
  /** True with "Tailor and use automatically" on. */
  autoUse(userId: string): Promise<boolean>;
  /** Writes, checks and auto-approves a resume for this application now. Never throws. */
  tailorNow(userId: string, applicationId: string, posting: string, signal: AbortSignal): Promise<AutoTailorResult>;
  /** Records why an automatic run used the normal resume. */
  usedDefault(userId: string, applicationId: string, reason: string): Promise<void>;
}

export function createRunTailoring(d: {
  db: Db;
  storage: ObjectStorage;
  queue: Queue;
  ai?: AiRuntime | null;
  log?: Logger;
  timeoutMs?: number;
}): RunTailoring {
  const log = d.log ?? pino({ level: "silent" });

  /**
   * Ends with a candidate that passes the automatic-use gate (from a new draft, or an earlier one nobody touched), or a
   * reason. Never approves: a late finish stays a draft.
   */
  async function draftNow(userId: string, applicationId: string, posting: string, signal: AbortSignal): Promise<AutoUseCandidate | string> {
    const existing = await getLatestTailored(d.db, userId, applicationId);
    // The user's "Use original" is never overwritten.
    if (existing && existing.status !== "DRAFT") return existing.status === "REJECTED" ? "CHOSE_ORIGINAL" : "FILE_UNREADABLE";
    const subject = await getTailorSubject(d.db, userId, applicationId);
    if (!subject) return "NO_PROFILE";
    if (!hasBullets(subject)) return "NO_EXPERIENCE";
    const check = (row: TailoredRow, waiting: boolean) => prepareAutoUse(d.db, d.storage, { userId, applicationId, row, subject, posting, waiting });
    // Never written again: an untouched draft is checked as it is, an edited one is left to the user.
    if (existing) return check(existing, true);
    if (!d.ai) return "NOT_CONFIGURED";
    const began = performance.now();
    const timing = newTiming();
    const startedMs = Date.now();
    const stage = (generation: string | null) => setTailoringState(d.db, userId, applicationId, { generation });
    await stage(stageValue("WRITING", startedMs));
    try {
      const written = await writeTailored({ ai: d.ai, log }, { userId, applicationId, subject, posting, signal, timing, maxPaceWaitMs: INTERACTIVE_MAX_WAIT_MS });
      signal.throwIfAborted();
      if (!written.ok) return written.code;
      await stage(stageValue("CHECKING", startedMs));
      const saved = await saveNewDraft(d.db, d.storage, { userId, applicationId, content: written.content, subject, posting });
      Object.assign(timing, saved.timing);
      const row = await getLatestTailored(d.db, userId, applicationId);
      return row?.id === saved.id ? await check(row, false) : "DRAFT_WAITING";
    } finally {
      // The card stops saying "Writing". After an abort the caller records the outcome instead, so a late clear here
      // cannot wipe the retry it queues.
      if (!signal.aborted) await stage(null).catch(() => log.warn({ applicationId }, "resume.stage_clear_failed"));
      log.info({ applicationId, ...timing, totalMs: since(began) }, "resume.tailor_timing");
    }
  }

  /** A captured sign-in page must not replace a description the user pasted. */
  async function keepPosting(userId: string, applicationId: string, posting: string): Promise<boolean> {
    const company = (await getTailorSubject(d.db, userId, applicationId))?.company ?? "";
    const real = looksLikePosting(posting, company);
    if (real) await setTailoringState(d.db, userId, applicationId, { postingText: posting });
    return real;
  }

  async function captured(userId: string, applicationId: string, posting: string): Promise<void> {
    await keepPosting(userId, applicationId, posting);
    if (!(await isTailoringEnabled(d.db, userId)) || (await getLatestTailored(d.db, userId, applicationId))) return;
    await setTailoringState(d.db, userId, applicationId, { generation: stageValue("QUEUED", Date.now()) });
    await enqueueResumeTailor(d.queue, userId, applicationId);
  }

  async function usedDefault(userId: string, applicationId: string, reason: string): Promise<void> {
    await setTailoringState(d.db, userId, applicationId, { resumeUsed: "ORIGINAL", generation: `AUTO_${reason}` });
    await recordResumeFallbackEvent(d.db, userId, applicationId, reason);
    log.info({ applicationId, code: reason }, "resume.auto_fallback");
  }

  return {
    async approvedResume(userId, applicationId) {
      const key = await getApprovedFileKey(d.db, userId, applicationId);
      const file = key ? await loadResumeFile(d.storage, key) : null;
      if (file || (await isTailoringEnabled(d.db, userId))) {
        await setTailoringState(d.db, userId, applicationId, { resumeUsed: file ? "TAILORED" : "ORIGINAL" });
      }
      return file && key ? { ...file, resume: { key, tailored: true } } : null;
    },
    captured,
    autoUse: (userId) => isTailorAutoUse(d.db, userId),
    usedDefault,
    async tailorNow(userId, applicationId, raw, signal) {
      const fallback = async (reason: string): Promise<AutoTailorResult> => {
        await usedDefault(userId, applicationId, reason).catch(() => log.warn({ applicationId }, "resume.auto_note_failed"));
        return { kind: "DEFAULT", reason };
      };
      const timeout = AbortSignal.timeout(d.timeoutMs ?? DEFAULT_TAILOR_INLINE_TIMEOUT_MS);
      const stop = AbortSignal.any([signal, timeout]);
      try {
        const posting = cleanPostingText(raw);
        const real = await keepPosting(userId, applicationId, posting);
        if (!real || !isUsablePosting(posting)) return await fallback("NO_POSTING");
        const draft = await untilAborted(draftNow(userId, applicationId, posting, stop), stop);
        if (typeof draft === "string") {
          const result = await fallback(draft);
          // The model's reply was unusable: a queued draft, which can wait for the rate limit, is still worth writing.
          if (draft === "INVALID_OUTPUT") await captured(userId, applicationId, raw).catch(() => log.warn({ applicationId }, "resume.auto_queue_failed"));
          return result;
        }
        const file = await loadResumeFile(d.storage, draft.fileKey);
        if (!file) return await fallback("FILE_UNREADABLE");
        signal.throwIfAborted();
        if (!(await autoApproveTailored(d.db, userId, applicationId, draft.id, draft))) {
          await removeOwn(d.storage, userId, [draft.fileKey]);
          return await fallback("NOT_APPROVED");
        }
        await removeOwn(d.storage, userId, [draft.staleKey]).catch(() => log.warn({ applicationId }, "resume.stale_delete_failed"));
        await setTailoringState(d.db, userId, applicationId, { resumeUsed: "TAILORED", generation: null });
        log.info({ applicationId }, "resume.auto_tailored");
        return { kind: "TAILORED", file: { ...file, resume: { key: draft.fileKey, tailored: true } }, readFirst: needsReading({ ...draft, autoApproved: true }) };
      } catch (e) {
        // The run itself is ending: nothing to record.
        if (signal.aborted) {
          await setTailoringState(d.db, userId, applicationId, { generation: null }).catch(() => {});
          return { kind: "DEFAULT", reason: "CANCELLED" };
        }
        log.warn({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "resume.auto_error");
        const result = await fallback(timeout.aborted ? "TIMEOUT" : "FAILED");
        // Too slow to use now: still leave the user a draft to look at, the ordinary way.
        if (timeout.aborted) await captured(userId, applicationId, raw).catch(() => log.warn({ applicationId }, "resume.auto_queue_failed"));
        return result;
      }
    },
  };
}
