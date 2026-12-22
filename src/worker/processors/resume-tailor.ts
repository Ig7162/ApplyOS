import type { Job, Queue } from "bullmq";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { getApprovedFileKey, getLatestTailored, getTailoringState, getTailorSubject, isTailoringEnabled, setTailoringState } from "@/db/tailored-resumes";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { cleanPostingText, isUsablePosting, jinaReaderUrl, postingTargetUrl } from "@/domain/job-posting";
import { assembleTailored, buildTailorMessages, parseTailorReply, TAILOR_MAX_TOKENS, TailorOutputError, type TailoredResume } from "@/domain/resume-tailor";
import type { PostingFetcher } from "@/lib/job-posting-fetcher";
import type { ObjectStorage } from "@/lib/storage";
import { saveNewDraft } from "@/lib/tailored-resume-service";
import { enqueueResumeTailor } from "@/queue/enqueue";
import { resumeTailorPayload } from "@/queue/payloads";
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
    if (![...subject.source.experience, ...subject.source.projects].some((e) => e.bullets.length > 0)) return await fail("NO_EXPERIENCE");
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

    const answers = buildCandidateAnswers(
      { schemaVersion: 1, basics: subject.source.basics, work: [], education: [], skills: [], certifications: [], projects: [] },
      {},
    );
    const session = d.ai.createSession(
      userId,
      buildAiContext({
        resume: { schemaVersion: 1, basics: subject.source.basics, work: [], education: [], skills: [], certifications: [], projects: [] },
        answers,
        job: { company: subject.company, title: subject.role },
      }),
      knownFacts(answers),
    );
    const messages = buildTailorMessages(subject.source, { company: subject.company, title: subject.role, posting });
    const signal = d.signal ?? new AbortController().signal;

    let content: TailoredResume | undefined;
    for (let attempt = 0; attempt < 2 && !content; attempt++) {
      const reply = await session.ask("WRITE", messages, TAILOR_MAX_TOKENS, signal);
      if (!reply.ok) return await fail(`AI_${reply.code}`);
      try {
        content = assembleTailored(subject.source, parseTailorReply(reply.text));
      } catch (e) {
        if (!(e instanceof TailorOutputError)) throw e;
        d.log.warn({ applicationId, reason: e.message }, "resume.tailor_bad_reply");
      }
    }
    if (!content) return await fail("INVALID_OUTPUT");

    await saveNewDraft(d.db, d.storage, { userId, applicationId, content, subject, posting });
    await setTailoringState(d.db, userId, applicationId, { generation: null });
    d.log.info({ applicationId }, "resume.tailor_drafted");
  } catch (e) {
    // The error itself may quote resume text: only its name is logged.
    d.log.error({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "resume.tailor_error");
    await setTailoringState(d.db, userId, applicationId, { generation: "FAILED" });
  }
}

/** What an application run needs from tailoring. Neither call ever blocks on the model. */
export interface RunTailoring {
  /** The approved tailored PDF for this application, or null to use the original. */
  approvedResume(userId: string, applicationId: string): Promise<FileUpload | null>;
  /** Keeps the captured posting text and, with tailoring on and nothing written yet, queues a draft. */
  captured(userId: string, applicationId: string, posting: string): Promise<void>;
}

export function createRunTailoring(d: { db: Db; storage: ObjectStorage; queue: Queue }): RunTailoring {
  return {
    async approvedResume(userId, applicationId) {
      const key = await getApprovedFileKey(d.db, userId, applicationId);
      const file = key ? await loadResumeFile(d.storage, key) : null;
      if (file || (await isTailoringEnabled(d.db, userId))) {
        await setTailoringState(d.db, userId, applicationId, { resumeUsed: file ? "TAILORED" : "ORIGINAL" });
      }
      return file;
    },
    async captured(userId, applicationId, posting) {
      await setTailoringState(d.db, userId, applicationId, { postingText: posting });
      if (!(await isTailoringEnabled(d.db, userId)) || (await getLatestTailored(d.db, userId, applicationId))) return;
      await setTailoringState(d.db, userId, applicationId, { generation: "QUEUED" });
      await enqueueResumeTailor(d.queue, userId, applicationId);
    },
  };
}
