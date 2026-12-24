import type { Job } from "bullmq";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { getScreeningSubject } from "@/db/screening-panel";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { acceptScreening, buildScreeningMessages, SCREENING_MAX_TOKENS } from "@/domain/screening-panel";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { writeScreening, type ScreeningRedis } from "@/lib/screening-panel-store";
import { screeningPanelPayload } from "@/queue/screening-panel";
import type { AiRuntime } from "../ai/session";

export interface ScreeningDeps {
  db: Db;
  redis: ScreeningRedis;
  /** Null = no AI provider configured. */
  ai: AiRuntime | null;
  keyring: EeoKeyring | null;
  log: Logger;
  signal?: AbortSignal;
}

/** One WRITE call for all three personas. Logs ids, counts and codes only. */
export async function processScreeningPanel(job: Pick<Job, "data">, d: ScreeningDeps): Promise<void> {
  const { userId, applicationId } = screeningPanelPayload.parse(job.data);
  const subject = await getScreeningSubject(d.db, userId, applicationId, d.keyring);
  if (!subject) return;
  const ref = { userId, applicationId, attempt: subject.attempt, resumeVersion: subject.resumeVersion };
  const fail = async (code: string) => {
    d.log.warn({ applicationId, code }, "screening.failed");
    await writeScreening(d.redis, ref, { state: "FAILED", code });
  };
  try {
    if (!d.ai) return await fail("NOT_CONFIGURED");
    const basics = { fullName: "Candidate", email: "candidate@example.invalid", location: { country: "US" }, links: [] };
    const resume = { schemaVersion: 1 as const, basics, work: [], education: [], skills: [], certifications: [], projects: [] };
    const answers = buildCandidateAnswers(resume, {});
    const session = d.ai.createSession(userId, buildAiContext({ resume, answers, job: { company: "", title: "" } }), knownFacts(answers));
    const signal = d.signal ?? new AbortController().signal;
    const messages = buildScreeningMessages(subject.inputs, subject.knockouts);
    const reply = await session.ask("WRITE", messages, SCREENING_MAX_TOKENS, signal, { interactive: true, timeoutMs: 30_000 });
    if (!reply.ok) return await fail(`AI_${reply.code}`);
    const personas = acceptScreening(reply.text, subject.inputs);
    if (!personas) return await fail("INVALID_OUTPUT");
    d.log.info(
      { applicationId, personas: personas.length, points: personas.reduce((n, p) => n + p.reasons.length + p.suggestions.length, 0), knockouts: subject.knockouts.length },
      "screening.done",
    );
    await writeScreening(d.redis, ref, { state: "DONE", personas });
  } catch (e) {
    d.log.error({ applicationId, errName: e instanceof Error ? e.name : "unknown" }, "screening.error");
    await writeScreening(d.redis, ref, { state: "FAILED", code: "FAILED" });
  }
}
