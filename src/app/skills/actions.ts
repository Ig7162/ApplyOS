"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { queueJobMatches } from "@/db/jobs";
import { getCompanyCap } from "@/db/company-cap";
import { companyCapMessage } from "@/domain/company-cap";
import { loadCompanyContext } from "@/db/skill-companies";
import { dailyCapMessage, getDailyRunCap } from "@/db/run-quota";
import { bestToQueue, bulletWarnings, createPlan, dropPlan, finishPlan, getPlan, getSkillSource, reaimMatches, setRepoUrl, setStepChecked } from "@/db/skill-plans";
import { logger } from "@/lib/logger";
import { getRedis, getResumeTailorQueue, getRunQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { consumeSkillPlanQuota } from "@/lib/skill-plan-quota";
import { enqueueApplicationRun } from "@/queue/enqueue";
import { enqueueSkillPlan } from "@/queue/skill-plan";

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

export interface SkillFormState {
  message?: string;
  error?: string;
  warnings?: string[];
  /** The bullets whose warnings were shown; sending them again unchanged saves them. */
  seen?: string;
}

const planId = z.string().uuid();
const text = (form: FormData, name: string): string => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};

export async function makePlanAction(_prev: SkillFormState, form: FormData): Promise<SkillFormState> {
  const { userId } = await verifySession();
  const skill = z.string().min(1).max(30).safeParse(form.get("skill"));
  if (!skill.success) return { error: "Unknown skill." };
  const result = await createPlan(db, userId, skill.data, new Date());
  if (result.kind === "not_a_gap" || result.kind === "no_skill") return { error: "That skill is not one of your current gaps. Reload the page." };
  if (result.kind === "created") await queuePlan(userId, result.id);
  redirect(`/skills/${result.id}`);
}

async function queuePlan(userId: string, id: string): Promise<void> {
  try {
    if (await consumeSkillPlanQuota(getRedis(), userId)) await enqueueSkillPlan(getResumeTailorQueue(), userId, id);
  } catch (err) {
    logger.warn({ errName: err instanceof Error ? err.name : "unknown" }, "skill plan not queued; the template stays");
  }
}

/** "Build it for a company". An empty skill means the company's strongest technology the user already has. */
export async function makeCompanyPlanAction(_prev: SkillFormState, form: FormData): Promise<SkillFormState> {
  const { userId } = await verifySession();
  const parsed = z.object({ company: z.string().max(60), skill: z.string().max(30) }).safeParse({ company: form.get("company"), skill: form.get("skill") });
  if (!parsed.success) return { error: "Pick a company." };
  // The context is read here from the user's own rows and cache; the browser only names which one.
  const company = await loadCompanyContext(db, getRedis(), userId, parsed.data.company);
  if (!company) return { error: "Pick a company." };
  const result = await createPlan(db, userId, parsed.data.skill || null, new Date(), company);
  if (result.kind === "no_skill") return { error: `Nothing in your data matches a technology captured for ${company.name}. Pick a skill instead.` };
  if (result.kind === "not_a_gap") return { error: "That skill is not one of your current gaps. Reload the page." };
  if (result.kind === "exists") return { error: "You already started a plan for that skill. Open it under Your plans, or drop it first." };
  await queuePlan(userId, result.id);
  redirect(`/skills/${result.id}`);
}

export async function toggleStepAction(id: string, step: number, on: boolean): Promise<boolean> {
  const { userId } = await verifySession();
  const parsed = z.object({ id: planId, step: z.number().int().min(0).max(7), on: z.boolean() }).safeParse({ id, step, on });
  if (!parsed.success) return false;
  const saved = await setStepChecked(db, userId, parsed.data.id, parsed.data.step, parsed.data.on);
  revalidatePath(`/skills/${parsed.data.id}`);
  return saved;
}

export async function saveRepoAction(_prev: SkillFormState, form: FormData): Promise<SkillFormState> {
  const { userId } = await verifySession();
  const id = planId.safeParse(form.get("id"));
  if (!id.success || !(await setRepoUrl(db, userId, id.data, text(form, "repoUrl")))) return { error: "Use a link like https://github.com/you/project." };
  revalidatePath(`/skills/${id.data}`);
  return { message: "Saved." };
}

export async function dropPlanAction(form: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = planId.safeParse(form.get("id"));
  if (id.success) await dropPlan(db, userId, id.data);
  revalidatePath("/skills");
  redirect("/skills");
}

export async function finishPlanAction(_prev: SkillFormState, form: FormData): Promise<SkillFormState> {
  const { userId } = await verifySession();
  const id = planId.safeParse(form.get("id"));
  const plan = id.success ? await getPlan(db, userId, id.data) : null;
  if (!plan) return { error: "Plan not found." };
  const bullets = [0, 1, 2].map((i) => text(form, `bullet${i}`).trim()).filter(Boolean);
  const source = await getSkillSource(db, userId);
  if (!source) return { error: "Save your profile first." };
  const warnings = bulletWarnings(bullets, source, plan.skill);
  const seen = JSON.stringify(bullets);
  if (warnings.length > 0 && text(form, "seen") !== seen) return { warnings, seen };
  const result = await finishPlan(db, userId, plan.id, { projectName: text(form, "projectName"), bullets, confirmed: form.get("confirmed") === "on" });
  if (!result.ok) return { error: result.error, warnings, seen };
  revalidatePath(`/skills/${plan.id}`);
  revalidatePath("/skills");
  return { message: "Added to your profile facts." };
}

export async function queueBestAction(_prev: SkillFormState, form: FormData): Promise<SkillFormState> {
  const { userId } = await verifySession();
  const id = planId.safeParse(form.get("id"));
  const plan = id.success ? await getPlan(db, userId, id.data) : null;
  if (!plan || plan.status !== "DONE") return { error: "Finish the plan first." };
  // Recomputed here: the browser does not choose which jobs.
  const best = bestToQueue(await reaimMatches(db, userId, plan.skill, new Date()));
  if (best.length === 0) return { error: "Nothing to queue right now." };
  const result = await queueJobMatches(db, userId, best.map((m) => m.matchId), new Date(), { openOnly: true, companyCap: true });
  for (const q of result.queued) {
    try {
      await enqueueApplicationRun(getRunQueue(), db, q.applicationId, q.attemptCount);
    } catch (err) {
      logger.warn({ err, applicationId: q.applicationId }, "enqueue failed; reaper will retry");
    }
  }
  if (result.noProfile) return { error: "Save your profile first." };
  revalidatePath(`/skills/${plan.id}`);
  revalidatePath("/applications");
  const left = result.companyCapped > 0 ? ` ${companyCapMessage(result.companyCapped, await getCompanyCap(db, userId))}` : "";
  return {
    message: `Queued ${result.queued.length}.${left}`,
    ...(result.capped > 0 ? { error: `${result.capped} not queued. ${dailyCapMessage(await getDailyRunCap(db, userId))}` } : {}),
  };
}
