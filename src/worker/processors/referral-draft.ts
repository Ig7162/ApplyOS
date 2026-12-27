import type { Job } from "bullmq";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { applyAiDraft, getAskForWriting } from "@/db/referral-asks";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { buildReferralMessages, parseReferralReply, REFERRAL_MAX_TOKENS } from "@/domain/referral-draft";
import { referralDraftPayload } from "@/queue/payloads";
import type { AiRuntime } from "../ai/session";

export interface ReferralDraftDeps {
  db: Db;
  /** Null = no AI provider configured: the template stays. */
  ai: AiRuntime | null;
  log: Logger;
  signal?: AbortSignal;
}

/** Best effort: any failure leaves the template draft. Logs ids and codes only, never names, prompts or replies. */
export async function processReferralDraft(job: Pick<Job, "data">, d: ReferralDraftDeps): Promise<void> {
  const { userId, referralAskId } = referralDraftPayload.parse(job.data);
  if (!d.ai) return;
  try {
    const ask = await getAskForWriting(d.db, userId, referralAskId);
    if (!ask) return;
    const answers = buildCandidateAnswers(ask.resume, {});
    const session = d.ai.createSession(
      userId,
      buildAiContext({ resume: ask.resume, answers, job: { company: ask.company, title: ask.role } }),
      knownFacts(answers),
    );
    const messages = buildReferralMessages({
      channel: ask.channel,
      contact: { firstName: ask.firstName, title: ask.title },
      company: ask.company,
      role: ask.role,
      resume: ask.resume,
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await session.ask("WRITE", messages, REFERRAL_MAX_TOKENS, d.signal ?? new AbortController().signal);
      if (!reply.ok) {
        d.log.warn({ referralAskId, code: reply.code }, "referral.draft_failed");
        return;
      }
      const draft = parseReferralReply(ask.channel, reply.text);
      if (draft) {
        await applyAiDraft(d.db, userId, referralAskId, draft);
        d.log.info({ referralAskId }, "referral.drafted");
        return;
      }
    }
    d.log.warn({ referralAskId, code: "INVALID_OUTPUT" }, "referral.draft_failed");
  } catch (e) {
    d.log.error({ referralAskId, errName: e instanceof Error ? e.name : "unknown" }, "referral.draft_error");
  }
}
