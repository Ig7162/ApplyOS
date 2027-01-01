/** "Skill-to-offer" storage. Every query is scoped by userId. Plans and bullets are never logged. */
import { getJobSearches } from "@/db/job-searches";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getFitProfile, listJobMatches, type MatchRow } from "@/db/jobs";
import { getOvernightSettings } from "@/db/overnight-settings";
import { candidateProfiles, resumeFacts, skillPlans } from "@/db/schema";
import { resumeDataSchema } from "@/db/types";
import { isBlockedSite } from "@/domain/job-posting";
import { bestScoreFit, type FitPosting } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { buildSourceResume, EMPTY_RESUME_FACTS, resumeFactsSchema, sourceText, type SourceResume } from "@/domain/resume-facts";
import { userBulletIssues } from "@/domain/resume-lint";
import { GOOD_FIT, rankSkillGaps, withoutSkill, withSkill, type SkillGapReport } from "@/domain/skill-gaps";
import { cleanRepoUrl, copiesPlan, ideaProblem, ideaSchema, storedPlanSchema, userBulletsSchema, type PlanCompany, type ProjectIdea, type SkillPlanStatus, type StoredPlan } from "@/domain/skill-plan";
import { templateIdea } from "@/domain/skill-templates";
import { rankShownTech } from "@/domain/company-project";

export const MATCH_WINDOW_DAYS = 60;
/** resumeFactsSchema's limit. */
const MAX_FACT_PROJECTS = 10;

export interface SkillPlanRow {
  id: string;
  skill: string;
  status: SkillPlanStatus;
  plan: StoredPlan;
  repoUrl: string | null;
  createdAt: Date;
}

const columns = { id: skillPlans.id, skill: skillPlans.skill, status: skillPlans.status, plan: skillPlans.plan, repoUrl: skillPlans.repoUrl, createdAt: skillPlans.createdAt };
const own = (userId: string, id: string) => and(eq(skillPlans.id, id), eq(skillPlans.userId, userId));
const open = (userId: string, id: string) => and(own(userId, id), sql`${skillPlans.status} in ('PLANNED','IN_PROGRESS')`);
const parsed = (row: Omit<SkillPlanRow, "plan"> & { plan: unknown }): SkillPlanRow => ({ ...row, plan: storedPlanSchema.parse(row.plan) });

export async function listPlans(db: Db, userId: string): Promise<SkillPlanRow[]> {
  const rows = await db.select(columns).from(skillPlans).where(and(eq(skillPlans.userId, userId), ne(skillPlans.status, "DROPPED"))).orderBy(desc(skillPlans.createdAt));
  return rows.map(parsed);
}

export async function getPlan(db: Db, userId: string, id: string): Promise<SkillPlanRow | null> {
  const [row] = await db.select(columns).from(skillPlans).where(own(userId, id)).limit(1);
  return row ? parsed(row) : null;
}

/** The default profile as the tailored resume sees it. */
export async function getSkillSource(db: Db, userId: string): Promise<SourceResume | null> {
  const [row] = await db
    .select({ resume: candidateProfiles.resumeData, facts: resumeFacts.data })
    .from(candidateProfiles)
    .leftJoin(resumeFacts, and(eq(resumeFacts.candidateProfileId, candidateProfiles.id), eq(resumeFacts.userId, userId)))
    .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
    .limit(1);
  const resume = resumeDataSchema.safeParse(row?.resume);
  if (!resume.success) return null;
  const facts = resumeFactsSchema.safeParse(row?.facts ?? EMPTY_RESUME_FACTS);
  return buildSourceResume(resume.data, facts.success ? facts.data : EMPTY_RESUME_FACTS);
}

function fitPosting(m: MatchRow): FitPosting {
  const signals = jobSignalsSchema.safeParse(m.signals);
  return { ...m, signals: signals.success ? signals.data : null };
}

const since = (now: Date) => new Date(now.getTime() - MATCH_WINDOW_DAYS * 24 * 3600_000);

/** Null without a saved resume: "missing" would mean nothing. */
export async function loadSkillGaps(db: Db, userId: string, now: Date): Promise<SkillGapReport | null> {
  const source = await getSkillSource(db, userId);
  if (!source) return null;
  const [matches, criteria, profile, settings] = await Promise.all([
    listJobMatches(db, userId, ["NEW", "SAVED", "QUEUED"], 1000, { freshSince: since(now), newestFirst: true }),
    getJobSearches(db, userId),
    getFitProfile(db, userId, now),
    getOvernightSettings(db, userId),
  ]);
  return rankSkillGaps(matches.map(fitPosting), { criteria, profile, evidence: sourceText(source), threshold: settings.fitThreshold });
}

export type CreatePlanResult = { kind: "created" | "exists"; id: string } | { kind: "not_a_gap" } | { kind: "no_skill" };

/**
 * A plan is only made for a current top gap, or, for a company with no skill picked (null), its strongest technology the
 * user already shows. It starts from the template; a model may replace that later. A company plan also replaces a plan
 * for the same skill the user has not started on.
 */
export async function createPlan(db: Db, userId: string, wanted: string | null, now: Date, company?: PlanCompany): Promise<CreatePlanResult> {
  const plans = await db
    .select({ id: skillPlans.id, skill: skillPlans.skill, status: skillPlans.status, repoUrl: skillPlans.repoUrl })
    .from(skillPlans)
    .where(eq(skillPlans.userId, userId));
  const planFor = (skill: string) => plans.find((p) => p.skill === skill && p.status !== "DROPPED");
  const replaceable = (skill: string) => {
    const p = planFor(skill);
    return !p || (company !== undefined && p.status === "PLANNED" && !p.repoUrl);
  };
  const source = await getSkillSource(db, userId);
  let skill = wanted;
  if (skill === null) {
    const ranked = company && source ? rankShownTech(company, source) : [];
    skill = ranked.find(replaceable) ?? ranked[0] ?? null;
    if (skill === null) return { kind: "no_skill" };
  }
  if (!replaceable(skill)) return { kind: "exists", id: planFor(skill)!.id };
  if (wanted !== null) {
    const report = await loadSkillGaps(db, userId, now);
    if (!report?.gaps.some((g) => g.skill === wanted)) return { kind: "not_a_gap" };
  }
  const plan = storedPlanSchema.parse({ idea: templateIdea(skill, source?.projects[0]?.name), source: "template", checked: [], company });
  const fresh = { status: "PLANNED" as const, plan, repoUrl: null, createdAt: now, updatedAt: now };
  const [row] = await db
    .insert(skillPlans)
    .values({ userId, skill, ...fresh })
    .onConflictDoUpdate({
      target: [skillPlans.userId, skillPlans.skill],
      set: fresh,
      setWhere: company
        ? sql`${skillPlans.status} = 'DROPPED' or (${skillPlans.status} = 'PLANNED' and ${skillPlans.repoUrl} is null)`
        : eq(skillPlans.status, "DROPPED"),
    })
    .returning({ id: skillPlans.id });
  return row ? { kind: "created", id: row.id } : { kind: "not_a_gap" };
}

/** The model's idea replaces the template only while the user has not started on it. */
export async function applyAiIdea(db: Db, userId: string, id: string, idea: ProjectIdea): Promise<boolean> {
  const row = await getPlan(db, userId, id);
  if (!row || row.status !== "PLANNED" || row.plan.source !== "template" || row.plan.checked.length > 0) return false;
  const clean = ideaSchema.parse(idea);
  if (ideaProblem(clean, row.skill, row.plan.company?.name)) return false;
  const rows = await db
    .update(skillPlans)
    .set({ plan: { ...row.plan, idea: clean, source: "ai", checked: [] }, updatedAt: new Date() })
    .where(and(own(userId, id), eq(skillPlans.status, "PLANNED")))
    .returning({ id: skillPlans.id });
  return rows.length === 1;
}

export async function setStepChecked(db: Db, userId: string, id: string, step: number, on: boolean): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ plan: skillPlans.plan }).from(skillPlans).where(open(userId, id)).for("update");
    if (!row) return false;
    const plan = storedPlanSchema.parse(row.plan);
    if (!Number.isInteger(step) || step < 0 || step >= plan.idea.steps.length) return false;
    const checked = [...new Set([...plan.checked.filter((i) => i !== step), ...(on ? [step] : [])])].sort((a, b) => a - b);
    await tx
      .update(skillPlans)
      .set({ plan: { ...plan, checked }, ...(checked.length > 0 ? { status: "IN_PROGRESS" as const } : {}), updatedAt: new Date() })
      .where(own(userId, id));
    return true;
  });
}

/** Empty clears it. False when the link is not a github.com repository or the plan is not this user's. */
export async function setRepoUrl(db: Db, userId: string, id: string, raw: string): Promise<boolean> {
  const url = raw.trim() === "" ? null : cleanRepoUrl(raw);
  if (raw.trim() !== "" && !url) return false;
  const rows = await db
    .update(skillPlans)
    .set({ repoUrl: url, ...(url ? { status: sql`case when ${skillPlans.status} = 'PLANNED' then 'IN_PROGRESS' else ${skillPlans.status} end` } : {}), updatedAt: new Date() })
    .where(and(own(userId, id), ne(skillPlans.status, "DROPPED")))
    .returning({ id: skillPlans.id });
  return rows.length === 1;
}

export async function dropPlan(db: Db, userId: string, id: string): Promise<boolean> {
  const rows = await db.update(skillPlans).set({ status: "DROPPED", updatedAt: new Date() }).where(open(userId, id)).returning({ id: skillPlans.id });
  return rows.length === 1;
}

export interface FinishInput {
  projectName: string;
  bullets: readonly string[];
  confirmed: boolean;
}
export type FinishResult = { ok: true } | { ok: false; error: string };

/** Lint notes on the user's bullets: warnings only, plus the placeholder error. */
export function bulletWarnings(bullets: readonly string[], source: SourceResume, skill: string): string[] {
  const evidence = `${sourceText(source)}\n${skill}`;
  return bullets.flatMap((b, i) => userBulletIssues(b, evidence).map((issue) => `Bullet ${i + 1}: ${issue.message}`));
}

/**
 * The only way a skill enters the user's data: their own bullets, and their word that they can claim it. Adds a
 * project to resume_facts with the skill as its technology.
 */
export async function finishPlan(db: Db, userId: string, id: string, input: FinishInput): Promise<FinishResult> {
  if (!input.confirmed) return { ok: false, error: "Tick the box to confirm you used the skill." };
  const name = input.projectName.trim();
  if (!name || name.length > 100) return { ok: false, error: "Give the project a name (100 characters at most)." };
  const bullets = userBulletsSchema.safeParse(input.bullets);
  if (!bullets.success) return { ok: false, error: bullets.error.issues[0]?.message ?? "Check your bullets." };

  return db.transaction(async (tx) => {
    const fail = (error: string): FinishResult => ({ ok: false, error });
    const [plan] = await tx.select(columns).from(skillPlans).where(open(userId, id)).for("update");
    if (!plan) return fail("This plan cannot be finished.");
    const { idea } = storedPlanSchema.parse(plan.plan);
    if (bullets.data.some((b) => copiesPlan(b, idea))) return fail("Write the bullets in your own words, about what you actually did.");

    const [profile] = await tx
      .select({ id: candidateProfiles.id, resume: candidateProfiles.resumeData, facts: resumeFacts.data })
      .from(candidateProfiles)
      .leftJoin(resumeFacts, and(eq(resumeFacts.candidateProfileId, candidateProfiles.id), eq(resumeFacts.userId, userId)))
      .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
      .limit(1);
    if (!profile) return fail("Save your profile first.");
    const facts = resumeFactsSchema.safeParse(profile.facts ?? EMPTY_RESUME_FACTS);
    const resume = resumeDataSchema.safeParse(profile.resume);
    if (!facts.success || !resume.success) return fail("Your profile facts could not be read.");
    if (userBulletIssues(bullets.data.join("\n"), "").some((i) => i.code === "placeholder")) return fail("Replace the placeholder with what really happened.");
    if (facts.data.projects.length >= MAX_FACT_PROJECTS) return fail(`Your profile already has ${MAX_FACT_PROJECTS} projects under Facts for tailored resumes. Remove one first.`);
    // A same-named project would hide the other one on tailored resumes.
    if ([...facts.data.projects, ...resume.data.projects].some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      return fail("You already have a project with that name. Choose another.");
    }

    const data = resumeFactsSchema.parse({
      ...facts.data,
      projects: [...facts.data.projects, { name, technologies: [plan.skill], bullets: bullets.data.map((text) => ({ text, impact: "" })) }],
    });
    await tx
      .insert(resumeFacts)
      .values({ candidateProfileId: profile.id, userId, data })
      .onConflictDoUpdate({ target: resumeFacts.candidateProfileId, set: { data, updatedAt: new Date() }, setWhere: eq(resumeFacts.userId, userId) });
    await tx.update(skillPlans).set({ status: "DONE", updatedAt: new Date() }).where(own(userId, id));
    return { ok: true };
  });
}

export interface ReaimMatch {
  matchId: string;
  company: string;
  title: string;
  before: number;
  after: number;
}

/** Undecided matches that fit better now that the skill is in the user's data, best first. */
export async function reaimMatches(db: Db, userId: string, skill: string, now: Date): Promise<ReaimMatch[]> {
  const [matches, criteria, profile] = await Promise.all([
    listJobMatches(db, userId, ["NEW", "SAVED"], 1000, { freshSince: since(now), newestFirst: true }),
    getJobSearches(db, userId),
    getFitProfile(db, userId, now),
  ]);
  const before = withoutSkill(profile, skill);
  const after = withSkill(before, skill);
  return matches
    .filter((m) => !blocked(m.url))
    .map((m) => ({ m, posting: fitPosting(m) }))
    .filter(({ posting }) => posting.signals?.tech.includes(skill))
    .map(({ m, posting }) => ({ matchId: m.matchId, company: m.company, title: m.title, before: bestScoreFit(posting, criteria, before).score, after: bestScoreFit(posting, criteria, after).score }))
    .filter((r) => r.after > r.before)
    .sort((a, b) => b.after - a.after || b.after - b.before - (a.after - a.before));
}

function blocked(url: string): boolean {
  try {
    return isBlockedSite(new URL(url).hostname);
  } catch {
    return true;
  }
}

export const REAIM_BATCH = 5;
/** The ones worth queuing: good fits only, a few at a time. */
export const bestToQueue = (matches: readonly ReaimMatch[]): ReaimMatch[] => matches.filter((m) => m.after >= GOOD_FIT).slice(0, REAIM_BATCH);
