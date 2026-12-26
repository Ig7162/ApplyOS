import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { jobMatches, jobPostings, jobSources, resumeFacts, skillPlans } from "@/db/schema";
import { resumeFactsSchema } from "@/domain/resume-facts";
import { templateIdea } from "@/domain/skill-templates";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { getFitProfile, queueJobMatches } from "./jobs";
import { applyAiIdea, bestToQueue, createPlan, finishPlan, getPlan, listPlans, loadSkillGaps, reaimMatches, setRepoUrl, setStepChecked } from "./skill-plans";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const now = new Date();
const BULLET = "Deployed my notes service to Azure from a pipeline";

async function setup() {
  const { user } = await seedApplication(db);
  const [source] = await db.insert(jobSources).values({ ats: "GREENHOUSE", slug: `s-${user.id.slice(0, 8)}`, label: "Acme" }).returning();
  const add = async (n: number, tech: string[]) => {
    const url = `https://boards.greenhouse.io/${source!.slug}/jobs/${n}`;
    const [posting] = await db
      .insert(jobPostings)
      .values({ sourceId: source!.id, externalId: String(n), title: "Software Engineer", location: "Raleigh, NC", url, urlNormalized: url.slice(8), signals: { noSponsorship: false, entryLevel: false, tech }, firstSeenAt: now, lastSeenAt: now })
      .returning();
    await db.insert(jobMatches).values({ userId: user.id, postingId: posting!.id, score: 80 });
  };
  await add(1, ["Azure"]);
  await add(2, ["Azure", "Docker"]);
  await add(3, ["Python"]);
  return user.id;
}

async function planned(userId: string) {
  const made = await createPlan(db, userId, "Azure", now);
  if (made.kind === "not_a_gap" || made.kind === "no_skill") throw new Error("expected a gap");
  return made.id;
}

describe("skill plans", () => {
  it("plans only a current gap, once, for its owner", async () => {
    const me = await setup();
    const other = await setup();
    expect((await loadSkillGaps(db, me, now))!.gaps[0]).toMatchObject({ skill: "Azure", inGood: 2 });
    expect(await createPlan(db, me, "Cobol", now)).toEqual({ kind: "not_a_gap" });
    const id = await planned(me);
    expect(await createPlan(db, me, "Azure", now)).toEqual({ kind: "exists", id });
    expect(await getPlan(db, other, id)).toBeNull();
    expect(await setStepChecked(db, other, id, 0, true)).toBe(false);
    expect(await setRepoUrl(db, other, id, "https://github.com/a/b")).toBe(false);
    expect(await finishPlan(db, other, id, { projectName: "X", bullets: [BULLET], confirmed: true })).toMatchObject({ ok: false });
    expect(await listPlans(db, other)).toEqual([]);
    expect(await applyAiIdea(db, other, id, templateIdea("Azure"))).toBe(false);
  });

  it("saves ticks, and keeps a started plan from being replaced", async () => {
    const me = await setup();
    const id = await planned(me);
    expect(await applyAiIdea(db, me, id, { ...templateIdea("Azure"), goal: "You have shipped Azure apps before, so do it again." })).toBe(false);
    expect(await setStepChecked(db, me, id, 1, true)).toBe(true);
    expect(await setStepChecked(db, me, id, 6, true)).toBe(true);
    expect(await setStepChecked(db, me, id, 7, true)).toBe(false);
    expect((await getPlan(db, me, id))!.status).toBe("IN_PROGRESS");
    expect(await applyAiIdea(db, me, id, templateIdea("Azure"))).toBe(false);
  });

  it("adds the skill only through the user's own bullets", async () => {
    const me = await setup();
    const id = await planned(me);
    const facts = async () => (await db.select().from(resumeFacts).where(eq(resumeFacts.userId, me)))[0]?.data;
    const finish = (over: object) => finishPlan(db, me, id, { projectName: "Notes", bullets: [BULLET], confirmed: true, ...over });
    for (const bad of [{ bullets: [] }, { bullets: ["  "] }, { confirmed: false }, { projectName: " " }, { bullets: [templateIdea("Azure").steps[3]!] }, { bullets: ["Cut build time by [X]% on Azure"] }]) {
      expect(await finish(bad)).toMatchObject({ ok: false });
    }
    expect(await facts()).toBeUndefined();
    expect((await getFitProfile(db, me, now)).skills).not.toContain("Azure");

    expect(await finish({})).toEqual({ ok: true });
    expect(resumeFactsSchema.parse(await facts()).projects).toEqual([{ name: "Notes", technologies: ["Azure"], bullets: [{ text: BULLET, impact: "" }] }]);
    expect((await getFitProfile(db, me, now)).skills).toContain("Azure");
    expect((await loadSkillGaps(db, me, now))!.gaps.map((g) => g.skill)).not.toContain("Azure");
    expect(await finish({ projectName: "Again" })).toMatchObject({ ok: false });
  });

  it("re-aims at the matches that now fit better and queues them through the usual path", async () => {
    const me = await setup();
    const id = await planned(me);
    await finishPlan(db, me, id, { projectName: "Notes", bullets: [BULLET], confirmed: true });
    const better = await reaimMatches(db, me, "Azure", now);
    expect(better).toHaveLength(2);
    expect(better.every((m) => m.after > m.before)).toBe(true);
    const result = await queueJobMatches(db, me, bestToQueue(better).map((m) => m.matchId), now, { openOnly: true });
    expect(result.queued).toHaveLength(2);
    expect(await reaimMatches(db, me, "Azure", now)).toEqual([]);
    expect(await db.select().from(jobMatches).where(and(eq(jobMatches.userId, me), eq(jobMatches.status, "QUEUED")))).toHaveLength(2);
  });

  it("can be planned again after being dropped", async () => {
    const me = await setup();
    const id = await planned(me);
    await db.update(skillPlans).set({ status: "DROPPED" }).where(eq(skillPlans.id, id));
    expect(await createPlan(db, me, "Azure", now)).toEqual({ kind: "created", id });
  });
});

describe("company plans", () => {
  const company = { name: "Acme", about: "Billing tools", stack: ["Azure"] };

  it("keeps the company through the model's idea and replaces only an untouched plan", async () => {
    const me = await setup();
    const id = await planned(me);
    expect(await createPlan(db, me, "Azure", now, company)).toEqual({ kind: "created", id });
    expect(await applyAiIdea(db, me, id, templateIdea("Azure"))).toBe(true);
    expect((await getPlan(db, me, id))!.plan.company).toEqual(company);
    await setStepChecked(db, me, id, 0, true);
    expect(await createPlan(db, me, "Azure", now, company)).toEqual({ kind: "exists", id });
    expect(await createPlan(db, me, null, now, { ...company, stack: ["Cobol"] })).toEqual({ kind: "no_skill" });
    expect((await db.select().from(resumeFacts).where(eq(resumeFacts.userId, me)))).toEqual([]);
  });
});
