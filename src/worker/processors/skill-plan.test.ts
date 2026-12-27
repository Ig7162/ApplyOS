import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pino from "pino";
import { skillPlans } from "@/db/schema";
import { getPlan } from "@/db/skill-plans";
import { templateIdea } from "@/domain/skill-templates";
import { consumeSkillPlanQuota, PLANS_PER_DAY } from "@/lib/skill-plan-quota";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { AiRuntime } from "../ai/session";
import { processSkillPlan } from "./skill-plan";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const replying = (text: string): AiRuntime => ({
  createSession: (_userId, context, facts) => ({ context, facts, usage: () => ({ calls: 0, byProvider: {} }), ask: async () => ({ ok: true, text, provider: "gemini" }) }),
});

async function run(ai: AiRuntime | null) {
  const { user } = await seedApplication(db);
  const [row] = await db.insert(skillPlans).values({ userId: user.id, skill: "Azure", plan: { idea: templateIdea("Azure"), source: "template", checked: [] } }).returning();
  await processSkillPlan({ data: { userId: user.id, planId: row!.id } }, { db, ai, log: pino({ level: "silent" }) });
  return (await getPlan(db, user.id, row!.id))!.plan;
}

describe("skill plan job", () => {
  it("keeps the template without a provider or with a reply that fails the checks", async () => {
    expect((await run(null)).source).toBe("template");
    const bad = { ...templateIdea("Azure"), demo: "Show it at https://evil.example.com/demo" };
    expect((await run(replying(JSON.stringify(bad)))).source).toBe("template");
  });

  it("uses a reply that passes", async () => {
    const plan = await run(replying(JSON.stringify({ ...templateIdea("Azure"), title: "Ship it to Azure" })));
    expect(plan).toMatchObject({ source: "ai", idea: { title: "Ship it to Azure" } });
  });

  it("caps model-written plans per user per day", async () => {
    const counts = new Map<string, number>();
    const redis = { incr: async (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1).get(k)!, expire: async () => 1 };
    for (let i = 0; i < PLANS_PER_DAY; i++) expect(await consumeSkillPlanQuota(redis, "u", 0)).toBe(true);
    expect(await consumeSkillPlanQuota(redis, "u", 0)).toBe(false);
    expect(await consumeSkillPlanQuota(redis, "u", 86_400_000)).toBe(true);
  });
});
