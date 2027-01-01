import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getCompanyCap, listCompanyApplications, recentCompanies, setCompanyCap } from "@/db/company-cap";
import { queueJobMatches } from "@/db/jobs";
import { applications, jobMatches, jobPostings, jobSources } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

let n = 0;
async function matches(userId: string, count: number, company: string) {
  const ids: string[] = [];
  const [source] = await db.insert(jobSources).values({ ats: "LEVER", slug: `${company}-${++n}`, label: company }).returning();
  for (let i = 0; i < count; i++) {
    const url = `https://jobs.lever.co/${company}-${n}/${i}`;
    const [posting] = await db.insert(jobPostings).values({ sourceId: source!.id, externalId: String(i), title: "Engineer", url, urlNormalized: url }).returning();
    const [match] = await db.insert(jobMatches).values({ userId, postingId: posting!.id, score: 90 }).returning();
    ids.push(match!.id);
  }
  return ids;
}

describe("the per-company cap", () => {
  it("defaults to 3 and is saved per user", async () => {
    const a = await seedApplication(db);
    const b = await seedApplication(db);
    expect(await getCompanyCap(db, a.user.id)).toBe(3);
    await setCompanyCap(db, a.user.id, "5");
    expect(await getCompanyCap(db, a.user.id)).toBe(5);
    expect(await getCompanyCap(db, b.user.id)).toBe(3);
    await expect(setCompanyCap(db, a.user.id, 0)).rejects.toThrow();
  });

  it("stops a batch at the cap and never a single choice", async () => {
    const { user } = await seedApplication(db);
    const ids = await matches(user.id, 5, "initech");
    const first = await queueJobMatches(db, user.id, ids.slice(0, 4), new Date(), { companyCap: true });
    expect(first.queued).toHaveLength(3);
    expect(first.companyCapped).toBe(1);
    expect((await queueJobMatches(db, user.id, ids.slice(3, 4), new Date(), { companyCap: true })).companyCapped).toBe(1);
    expect((await queueJobMatches(db, user.id, ids.slice(3, 4))).queued).toHaveLength(1);
    expect(await recentCompanies(db, user.id, new Date())).toHaveLength(5);
  });

  it("forgets applications older than 30 days", async () => {
    const { user } = await seedApplication(db);
    await db.update(applications).set({ createdAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(applications.userId, user.id));
    expect(await recentCompanies(db, user.id, new Date())).toEqual([]);
    expect(await listCompanyApplications(db, user.id)).toHaveLength(1);
  });
});
