import type { Job } from "bullmq";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { applyAiIdea, getPlan, getSkillSource } from "@/db/skill-plans";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { buildPlanMessages, parseIdeaReply, PLAN_MAX_TOKENS } from "@/domain/skill-plan";
import { skillPlanPayload } from "@/queue/skill-plan";
import type { AiRuntime } from "../ai/session";

export interface SkillPlanDeps {
  db: Db;
  /** Null = no AI provider configured; the template stays. */
  ai: AiRuntime | null;
  log: Logger;
  signal?: AbortSignal;
}

/** Replaces the template idea with a model-written one that passes the checks. Any failure leaves the template. */
export async function processSkillPlan(job: Pick<Job, "data">, d: SkillPlanDeps): Promise<void> {
  const { userId, planId } = skillPlanPayload.parse(job.data);
  if (!d.ai) return;
  try {
    const plan = await getPlan(d.db, userId, planId);
    if (!plan || plan.status !== "PLANNED" || plan.plan.source !== "template") return;
    const source = await getSkillSource(d.db, userId);
    if (!source) return;
    const resume = { schemaVersion: 1 as const, basics: source.basics, work: [], education: [], skills: [], certifications: [], projects: [] };
    const answers = buildCandidateAnswers(resume, {});
    const session = d.ai.createSession(userId, buildAiContext({ resume, answers, job: { company: "", title: "" } }), knownFacts(answers));
    const messages = buildPlanMessages(plan.skill, {
      projects: source.projects.map((p) => ({ name: p.name, technologies: p.technologies })),
      skills: source.skills.flatMap((s) => s.keywords),
    }, plan.plan.company);
    const signal = d.signal ?? new AbortController().signal;
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await session.ask("WRITE", messages, PLAN_MAX_TOKENS, signal);
      if (!reply.ok) return d.log.warn({ code: `AI_${reply.code}` }, "skill.plan_failed");
      const idea = parseIdeaReply(reply.text, plan.skill, plan.plan.company?.name);
      if (idea) {
        await applyAiIdea(d.db, userId, planId, idea);
        return;
      }
    }
    d.log.warn({ code: "REJECTED" }, "skill.plan_failed");
  } catch (e) {
    d.log.error({ errName: e instanceof Error ? e.name : "unknown" }, "skill.plan_error");
  }
}
