import type { Job } from "bullmq";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { getProfileFacts } from "@/db/tailored-resumes";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { acceptPolish, buildPolishMessages, POLISH_MAX_TOKENS } from "@/domain/portfolio-polish";
import { polishFingerprint, writePolish, type PolishRedis } from "@/lib/portfolio-polish-store";
import { portfolioPolishPayload } from "@/queue/portfolio";
import type { AiRuntime } from "../ai/session";

export interface PolishDeps {
  db: Db;
  redis: PolishRedis;
  /** Null = no AI provider configured. */
  ai: AiRuntime | null;
  log: Logger;
  signal?: AbortSignal;
}

/** Failures are a short code for the page; prompts, replies and resume text are never logged. */
export async function processPortfolioPolish(job: Pick<Job, "data">, d: PolishDeps): Promise<void> {
  const { userId } = portfolioPolishPayload.parse(job.data);
  const fail = async (code: string) => {
    d.log.warn({ code }, "portfolio.polish_failed");
    await writePolish(d.redis, userId, { state: "FAILED", code });
  };
  try {
    const profile = await getProfileFacts(d.db, userId);
    if (!profile) return await fail("NO_PROFILE");
    if (!d.ai) return await fail("NOT_CONFIGURED");
    const { source } = profile;
    const resume = { schemaVersion: 1 as const, basics: source.basics, work: [], education: [], skills: [], certifications: [], projects: [] };
    const answers = buildCandidateAnswers(resume, {});
    const session = d.ai.createSession(userId, buildAiContext({ resume, answers, job: { company: "", title: "" } }), knownFacts(answers));
    const messages = buildPolishMessages(source);
    const signal = d.signal ?? new AbortController().signal;
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await session.ask("WRITE", messages, POLISH_MAX_TOKENS, signal);
      if (!reply.ok) return await fail(`AI_${reply.code}`);
      const about = acceptPolish(reply.text, source);
      if (about) return await writePolish(d.redis, userId, { state: "DONE", about, fingerprint: polishFingerprint(source) });
    }
    await fail("NOT_SUPPORTED_BY_DATA");
  } catch (e) {
    d.log.error({ errName: e instanceof Error ? e.name : "unknown" }, "portfolio.polish_error");
    await writePolish(d.redis, userId, { state: "FAILED", code: "FAILED" });
  }
}
