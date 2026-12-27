/** Writes cover letters, and answers a run's cover letter field. Never logs letter, prompt or profile text. */
import type { Job, Queue } from "bullmq";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { autoApproveLetter, getCoverLetter, getCoverSettings, getCoverSubject, saveNewLetter, setCoverState, type CoverSubject } from "@/db/cover-letters";
import { setTailoringState } from "@/db/tailored-resumes";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import {
  buildLetterMessages, checkLetterReply, composeLetter, COVER_LETTERS_PER_DAY, COVER_MAX_TOKENS, templateParagraphs,
  type CompanyFacts, type LetterContent,
} from "@/domain/cover-letter";
import { deriveCompanyHost } from "@/domain/company-brief";
import { readBrief, readCompany, type BriefRedis } from "@/lib/company-brief-store";
import { letterEvidence, letterLinks, letterPayload, lintFor, postingFor } from "@/lib/cover-letter-service";
import type { CounterRedis } from "@/lib/generation-quota";
import { coverLetterPayload, enqueueCoverLetter } from "@/queue/cover-letter";
import { untilAborted } from "../abort";
import type { AiRuntime } from "../ai/session";
import type { CoverLetterAnswer, CoverLetterSource } from "../automation/types";

export interface CoverDeps {
  db: Db;
  redis: BriefRedis & CounterRedis;
  /** Null = no AI provider: the template letter is written. */
  ai: AiRuntime | null;
  log: Logger;
  signal?: AbortSignal;
}

export async function consumeCoverQuota(redis: CounterRedis, userId: string, now = Date.now()): Promise<boolean> {
  const key = `applyos:cover-cap:${userId}:${Math.floor(now / 86_400_000)}`;
  const used = await redis.incr(key);
  await redis.expire(key, 2 * 86_400);
  return used <= COVER_LETTERS_PER_DAY;
}

/** Only the company-only half of a brief that is already cached; nothing is fetched. */
async function cachedCompanyFacts(d: CoverDeps, userId: string, applicationId: string, subject: CoverSubject, posting: string): Promise<CompanyFacts | null> {
  try {
    const own = await readBrief(d.redis, userId, applicationId);
    if (own?.state === "DONE" && own.company) return own.company;
    const host = deriveCompanyHost({ company: subject.company, jobUrl: subject.jobUrl, posting });
    return host ? await readCompany(d.redis, userId, host) : null;
  } catch {
    return null;
  }
}

/** The candidate facts, worded as the approved tailored resume words them. */
function candidateFor(subject: CoverSubject) {
  const t = subject.tailored;
  const resume = {
    ...subject.resume,
    basics: { ...subject.resume.basics, summary: undefined },
    ...(t
      ? {
          work: subject.resume.work.map((w) => {
            const match = t.experience.find((e) => e.company === w.company && e.title === w.title);
            return match ? { ...w, highlights: match.bullets.map((b) => b.text) } : w;
          }),
          ...(t.skills.length > 0 ? { skills: t.skills.map((s) => ({ name: s.name, keywords: s.keywords })) } : {}),
        }
      : {}),
  };
  const answers = buildCandidateAnswers(resume, {});
  return { answers, context: buildAiContext({ resume, answers, facts: subject.facts, job: { company: subject.company, title: subject.role } }) };
}

/** One letter: the model, once more without what was refused, else the template. */
export async function writeLetter(
  d: CoverDeps,
  input: { userId: string; applicationId: string; subject: CoverSubject; posting: string; signal: AbortSignal },
): Promise<LetterContent | "TOO_MANY_TODAY"> {
  const { userId, applicationId, subject, posting, signal } = input;
  const settings = await getCoverSettings(d.db, userId);
  const { context, answers } = candidateFor(subject);
  const links = settings.includeLinks ? letterLinks(subject.resume) : [];
  const finish = (paragraphs: string[], source: LetterContent["source"]): LetterContent => {
    const text = composeLetter(paragraphs, subject.resume.basics.fullName, links);
    return { text, modelText: text, source, confirmations: [] };
  };
  const template = () => finish(templateParagraphs(context.candidate, subject.company, subject.role), "TEMPLATE");
  if (!d.ai) return template();
  // Redis down counts as over the cap: no uncounted calls.
  if (!(await consumeCoverQuota(d.redis, userId).catch(() => false))) return "TOO_MANY_TODAY";

  const brief = await cachedCompanyFacts(d, userId, applicationId, subject, posting);
  const session = d.ai.createSession(userId, context, knownFacts(answers));
  const facts = { candidate: context.candidate, company: subject.company, role: subject.role, posting, brief };
  let refused: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await session.ask("WRITE", buildLetterMessages(facts, refused), COVER_MAX_TOKENS, signal, { interactive: true, timeoutMs: 25_000 });
    if (!reply.ok) {
      d.log.warn({ applicationId, code: reply.code }, "cover.ai_failed");
      break;
    }
    const checked = checkLetterReply(reply.text, { evidence: letterEvidence(subject), company: subject.company, role: subject.role, posting, brief });
    if (checked.kind === "OK") return finish(checked.paragraphs, "AI");
    d.log.info({ applicationId, attempt, codes: [...new Set(checked.codes)] }, "cover.refused");
    refused = checked.refused;
  }
  return template();
}

/** Writes and stores one draft. Returns its version, or null when nothing was stored. */
async function draft(d: CoverDeps, userId: string, applicationId: string, captured: string | undefined, signal: AbortSignal): Promise<number | null> {
  const subject = await getCoverSubject(d.db, userId, applicationId);
  if (!subject) return null;
  await setCoverState(d.db, userId, applicationId, { generation: "QUEUED" });
  const before = await getCoverLetter(d.db, userId, applicationId);
  if (!before) return null;
  const content = await writeLetter(d, { userId, applicationId, subject, posting: postingFor(subject, captured), signal });
  if (content === "TOO_MANY_TODAY") {
    await setCoverState(d.db, userId, applicationId, { generation: content });
    return null;
  }
  signal.throwIfAborted();
  const version = await saveNewLetter(d.db, { userId, applicationId, content, lint: lintFor(content, subject), expectedVersion: before.version });
  if (version === null) await setCoverState(d.db, userId, applicationId, { generation: null });
  return version;
}

const JOB_TIMEOUT_MS = 75_000;

export async function processCoverLetter(job: Pick<Job, "data">, d: CoverDeps): Promise<void> {
  const { userId, applicationId, rewrite } = coverLetterPayload.parse(job.data);
  const deadline = AbortSignal.timeout(JOB_TIMEOUT_MS);
  const signal = d.signal ? AbortSignal.any([d.signal, deadline]) : deadline;
  try {
    const existing = await getCoverLetter(d.db, userId, applicationId);
    // A letter the user may have edited is only replaced when they asked.
    if (existing?.content && !rewrite) return void (await setCoverState(d.db, userId, applicationId, { generation: null }));
    await untilAborted(draft(d, userId, applicationId, undefined, signal), signal);
    d.log.info({ applicationId }, "cover.drafted");
  } catch (e) {
    d.log.error({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "cover.error");
    await setCoverState(d.db, userId, applicationId, { generation: deadline.aborted ? "TIMEOUT" : "FAILED" }).catch(() => undefined);
  }
}

export interface RunCoverOptions {
  signal: AbortSignal;
  /** The job description the run captured, if any. */
  posting(): string;
  /** Called around the model call, so it is not taken from the run's time budget. */
  pause?(): void;
  resume?(): void;
}

export interface RunCoverLetters {
  /** Null when the user switched cover letters off: fields are then left as before. */
  forRun(userId: string, applicationId: string, run: RunCoverOptions): Promise<CoverLetterSource | null>;
}

export function createRunCoverLetters(d: CoverDeps & { queue: Queue; timeoutMs?: number }): RunCoverLetters {
  return {
    async forRun(userId, applicationId, run) {
      const settings = await getCoverSettings(d.db, userId);
      if (settings.mode === "off") return null;

      const approvedAnswer = async (): Promise<CoverLetterAnswer | null> => {
        const [row, subject] = await Promise.all([getCoverLetter(d.db, userId, applicationId), getCoverSubject(d.db, userId, applicationId)]);
        if (row?.status !== "APPROVED" || !row.content || !subject) return null;
        const payload = await letterPayload(row.content.text, subject.resume, settings);
        return { kind: "USE", letter: { ...payload, aiUnread: row.autoApproved } };
      };

      const decide = async (required: boolean): Promise<CoverLetterAnswer> => {
        const none: CoverLetterAnswer = { kind: required ? "MISSING" : "SKIP" };
        if (!required && settings.mode === "when_required") return { kind: "SKIP" };
        const approved = await approvedAnswer();
        if (approved) return approved;
        const row = await getCoverLetter(d.db, userId, applicationId);
        // "Don't use one": their choice stands.
        if (row?.status === "REJECTED") return { ...none, declined: true };
        if (row?.content) return none;
        if (settings.autoUse) {
          run.pause?.();
          try {
            const limit = AbortSignal.any([run.signal, AbortSignal.timeout(d.timeoutMs ?? 60_000)]);
            const version = await untilAborted(draft(d, userId, applicationId, run.posting(), limit), limit);
            if (version !== null && (await autoApproveLetter(d.db, userId, applicationId, version))) return (await approvedAnswer()) ?? none;
            return none;
          } finally {
            run.resume?.();
          }
        }
        if (row?.generation !== "QUEUED") {
          await setCoverState(d.db, userId, applicationId, { generation: "QUEUED" });
          // The queued job reads the posting from storage: keep what this run saw.
          const captured = run.posting();
          if (captured && !(await getCoverSubject(d.db, userId, applicationId))?.posting) {
            await setTailoringState(d.db, userId, applicationId, { postingText: captured.slice(0, 20_000) });
          }
          await enqueueCoverLetter(d.queue, userId, applicationId);
        }
        return none;
      };

      return {
        async forField({ required }) {
          try {
            return await decide(required);
          } catch (e) {
            if (run.signal.aborted) throw e;
            d.log.warn({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "cover.run_failed");
            // Never leave the card saying it is being written.
            await setCoverState(d.db, userId, applicationId, { generation: "FAILED" }).catch(() => undefined);
            return { kind: required ? "MISSING" : "SKIP" };
          }
        },
        async used(ok) {
          await setCoverState(d.db, userId, applicationId, { formState: ok ? "ON_FORM" : "FAILED" }).catch(() => undefined);
        },
      };
    },
  };
}
