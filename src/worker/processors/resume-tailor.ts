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
  type TailorSubject,
} from "@/db/tailored-resumes";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { cleanPostingText, isUsablePosting, jinaReaderUrl, postingTargetUrl } from "@/domain/job-posting";
import { assembleTailored, buildTailorMessages, parseTailorReply, TAILOR_MAX_TOKENS, TailorOutputError, type TailoredResume } from "@/domain/resume-tailor";
import type { PostingFetcher } from "@/lib/job-posting-fetcher";
import type { ObjectStorage } from "@/lib/storage";
import { saveNewDraft } from "@/lib/tailored-resume-service";
import { enqueueResumeTailor } from "@/queue/enqueue";
import { resumeTailorPayload } from "@/queue/payloads";
import { untilAborted } from "../abort";
import type { AiRuntime } from "../ai/session";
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
}

type Written = { ok: true; content: TailoredResume } | { ok: false; code: string };

const hasBullets = (s: TailorSubject) => [...s.source.experience, ...s.source.projects].some((e) => e.bullets.length > 0);

/** The model call, shared by the queued draft and the inline run: same provider, caps and sent fields. Stores nothing. */
async function writeTailored(
  d: { ai: AiRuntime; log: Logger },
  input: { userId: string; applicationId: string; subject: TailorSubject; posting: string; signal: AbortSignal },
): Promise<Written> {
  const { userId, applicationId, subject, posting, signal } = input;
  const resume = { schemaVersion: 1 as const, basics: subject.source.basics, work: [], education: [], skills: [], certifications: [], projects: [] };
  const answers = buildCandidateAnswers(resume, {});
  const session = d.ai.createSession(userId, buildAiContext({ resume, answers, job: { company: subject.company, title: subject.role } }), knownFacts(answers));
  const messages = buildTailorMessages(subject.source, { company: subject.company, title: subject.role, posting });
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await session.ask("WRITE", messages, TAILOR_MAX_TOKENS, signal);
    if (!reply.ok) return { ok: false, code: `AI_${reply.code}` };
    try {
      return { ok: true, content: assembleTailored(subject.source, parseTailorReply(reply.text)) };
    } catch (e) {
      if (!(e instanceof TailorOutputError)) throw e;
      d.log.warn({ applicationId, reason: e.message }, "resume.tailor_bad_reply");
    }
  }
  return { ok: false, code: "INVALID_OUTPUT" };
}

/** Writes one DRAFT. Failures are recorded as a short code for the card; prompts and resume text are never logged. */
export async function processResumeTailor(job: Pick<Job, "data">, d: TailorDeps): Promise<void> {
  const { userId, applicationId } = resumeTailorPayload.parse(job.data);
  const fail = async (code: string) => {
    d.log.warn({ applicationId, code }, "resume.tailor_failed");
    await setTailoringState(d.db, userId, applicationId, { generation: code });
  };
  try {
    const subject = await getTailorSubject(d.db, userId, applicationId);
    if (!subject) return await fail("NO_PROFILE");
    if (!hasBullets(subject)) return await fail("NO_EXPERIENCE");
    if (!d.ai) return await fail("NOT_CONFIGURED");

    let posting = (await getTailoringState(d.db, userId, applicationId))?.postingText ?? "";
    if (!posting && d.fetcher) {
      const target = postingTargetUrl(subject.jobUrl);
      if (target.ok) {
        try {
          const text = cleanPostingText(await d.fetcher.fetchText(jinaReaderUrl(target.target)));
          if (isUsablePosting(text)) {
            posting = text;
            await setTailoringState(d.db, userId, applicationId, { postingText: text });
          }
        } catch (e) {
          d.log.warn({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "resume.posting_fetch_failed");
        }
      }
    }
    if (!posting) return await fail("NO_POSTING");

    const signal = d.signal ?? new AbortController().signal;
    const written = await writeTailored({ ai: d.ai, log: d.log }, { userId, applicationId, subject, posting, signal });
    if (!written.ok) return await fail(written.code);

    await saveNewDraft(d.db, d.storage, { userId, applicationId, content: written.content, subject, posting });
    await setTailoringState(d.db, userId, applicationId, { generation: null });
    d.log.info({ applicationId }, "resume.tailor_drafted");
  } catch (e) {
    // The error itself may quote resume text: only its name is logged.
    d.log.error({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "resume.tailor_error");
    await setTailoringState(d.db, userId, applicationId, { generation: "FAILED" });
  }
}

export const DEFAULT_TAILOR_INLINE_TIMEOUT_MS = 60_000;

/** `reason` is a short code: it goes into the application's history and the card, never any content. */
export type AutoTailorResult = { kind: "TAILORED"; file: FileUpload } | { kind: "DEFAULT"; reason: string };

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

  /** Ends with a stored DRAFT that has no lint finding at all, or a reason. Never approves: a late finish stays a draft. */
  async function draftNow(userId: string, applicationId: string, posting: string, signal: AbortSignal): Promise<{ id: string; fileKey: string } | string> {
    const existing = await getLatestTailored(d.db, userId, applicationId);
    // The user's "Use original", or a draft they may be editing, is never overwritten.
    if (existing) return existing.status === "REJECTED" ? "CHOSE_ORIGINAL" : existing.status === "APPROVED" ? "FILE_UNREADABLE" : "DRAFT_WAITING";
    const subject = await getTailorSubject(d.db, userId, applicationId);
    if (!subject) return "NO_PROFILE";
    if (!hasBullets(subject)) return "NO_EXPERIENCE";
    if (!d.ai) return "NOT_CONFIGURED";
    const written = await writeTailored({ ai: d.ai, log }, { userId, applicationId, subject, posting, signal });
    signal.throwIfAborted();
    if (!written.ok) return written.code;
    const saved = await saveNewDraft(d.db, d.storage, { userId, applicationId, content: written.content, subject, posting });
    return saved.lint.issues.length > 0 ? "LINT_FINDING" : saved;
  }

  async function captured(userId: string, applicationId: string, posting: string): Promise<void> {
    await setTailoringState(d.db, userId, applicationId, { postingText: posting });
    if (!(await isTailoringEnabled(d.db, userId)) || (await getLatestTailored(d.db, userId, applicationId))) return;
    await setTailoringState(d.db, userId, applicationId, { generation: "QUEUED" });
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
      return file;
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
        await setTailoringState(d.db, userId, applicationId, { postingText: posting });
        if (!isUsablePosting(posting)) return await fallback("NO_POSTING");
        const draft = await untilAborted(draftNow(userId, applicationId, posting, stop), stop);
        if (typeof draft === "string") return await fallback(draft);
        const file = await loadResumeFile(d.storage, draft.fileKey);
        if (!file) return await fallback("FILE_UNREADABLE");
        signal.throwIfAborted();
        if (!(await autoApproveTailored(d.db, userId, applicationId, draft.id))) return await fallback("NOT_APPROVED");
        await setTailoringState(d.db, userId, applicationId, { resumeUsed: "TAILORED", generation: null });
        log.info({ applicationId }, "resume.auto_tailored");
        return { kind: "TAILORED", file };
      } catch (e) {
        // The run itself is ending: nothing to record.
        if (signal.aborted) return { kind: "DEFAULT", reason: "CANCELLED" };
        log.warn({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "resume.auto_error");
        const result = await fallback(timeout.aborted ? "TIMEOUT" : "FAILED");
        // Too slow to use now: still leave the user a draft to look at, the ordinary way.
        if (timeout.aborted) await captured(userId, applicationId, raw).catch(() => log.warn({ applicationId }, "resume.auto_queue_failed"));
        return result;
      }
    },
  };
}
