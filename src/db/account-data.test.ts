import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, seedApplication } from "@/test/pglite";
import { deleteUserData, isOnlyUser, liveApplicationIds, loadDataCounts } from "./account-data";
import { applicationEvents, applications, candidateProfiles, contacts, learnedAnswers, sessions, users, userSettings, verifications } from "./schema";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

const rowsOf = async <T>(query: ReturnType<typeof sql>) => (await t.db.execute(query)).rows as T[];

async function seed() {
  const s = await seedApplication(t.db);
  const userId = s.user.id;
  await t.db.insert(applicationEvents).values({ applicationId: s.app.id, toStatus: "QUEUED", actor: "USER" });
  await t.db.insert(learnedAnswers).values({ userId, label: "Why?", labelKey: "why", kind: "text", answer: { values: ["x"] }, sourceApplicationId: s.app.id });
  await t.db.insert(contacts).values({ userId, firstName: "A", lastName: "B", company: "Acme", companyKey: "acme", source: "manual" });
  await t.db.insert(sessions).values({ userId, token: `t-${userId}`, expiresAt: new Date(Date.now() + 60_000) });
  await t.db.insert(userSettings).values({ userId });
  return { userId, id: s.app.id };
}

describe("account data", () => {
  it("counts only the user's own", async () => {
    const mine = await seed();
    await seed();
    expect(await loadDataCounts(t.db, mine.userId)).toEqual({ savedAnswers: 1, applications: 1, documents: 0, contacts: 1, workdayAccounts: 0, sentRecords: 0, mailConnected: false });
    expect(await isOnlyUser(t.db, mine.userId)).toBe(false);
  });

  it("deletes everything of that user and nothing of anyone else's", async () => {
    const mine = await seed();
    const theirs = await seed();
    await t.db.insert(verifications).values({ identifier: "hashed", value: mine.userId, expiresAt: new Date(Date.now() + 60_000) });
    const files = vi.fn(async () => undefined);
    expect(await deleteUserData(t.db, mine.userId, files)).toEqual({ deleted: true, applicationIds: [mine.id] });
    expect(files).toHaveBeenCalledOnce();
    const owned = await rowsOf<{ table: string }>(sql`select table_name as "table" from information_schema.columns where table_schema = 'public' and column_name = 'user_id'`);
    expect(owned.length).toBeGreaterThan(20);
    for (const { table } of owned) {
      const [left] = await rowsOf<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)} where user_id = ${mine.userId}`);
      expect({ table, n: left?.n }).toEqual({ table, n: 0 });
    }
    expect(await t.db.select().from(users).where(eq(users.id, mine.userId))).toEqual([]);
    expect(await t.db.select().from(verifications).where(eq(verifications.value, mine.userId))).toEqual([]);
    expect(await t.db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, mine.id))).toEqual([]);
    expect(await loadDataCounts(t.db, theirs.userId)).toMatchObject({ savedAnswers: 1, applications: 1, contacts: 1 });
    expect(await t.db.select().from(sessions).where(eq(sessions.userId, theirs.userId))).toHaveLength(1);
  });

  it("reaches every table that holds a user's rows, new ones included", async () => {
    // A user_id with no foreign key, or one that does not cascade, would leave rows behind.
    const loose = await rowsOf<{ table: string }>(sql`
      select c.table_name as "table" from information_schema.columns c
      where c.table_schema = 'public' and c.column_name = 'user_id' and not exists (
        select 1 from pg_constraint k where k.contype = 'f' and k.confdeltype = 'c'
          and k.conrelid = format('public.%I', c.table_name)::regclass and k.confrelid = 'public.users'::regclass
      )`);
    expect(loose).toEqual([]);
    const restricting = await rowsOf<{ child: string; parent: string }>(sql`
      select conrelid::regclass::text as child, confrelid::regclass::text as parent from pg_constraint
      where contype = 'f' and confdeltype in ('r', 'a') order by 1`);
    // deleteUserData removes applications first for this one. Another entry here needs the same thought.
    expect(restricting).toEqual([{ child: "applications", parent: "candidate_profiles" }]);
  });

  it("changes nothing while a job is being filled, or when a file cannot be removed", async () => {
    const mine = await seed();
    await t.db.update(applications).set({ status: "RUNNING", startedAt: new Date() }).where(eq(applications.id, mine.id));
    const files = vi.fn(async () => undefined);
    expect(await liveApplicationIds(t.db, mine.userId)).toEqual([mine.id]);
    expect(await deleteUserData(t.db, mine.userId, files)).toEqual({ deleted: false, live: 1 });
    expect(files).not.toHaveBeenCalled();

    await t.db.update(applications).set({ status: "QUEUED" }).where(eq(applications.id, mine.id));
    await expect(deleteUserData(t.db, mine.userId, async () => { throw new Error("disk"); })).rejects.toThrow("disk");
    expect(await loadDataCounts(t.db, mine.userId)).toMatchObject({ applications: 1, savedAnswers: 1 });
    expect(await t.db.select().from(candidateProfiles).where(eq(candidateProfiles.userId, mine.userId))).toHaveLength(1);
  });
});
