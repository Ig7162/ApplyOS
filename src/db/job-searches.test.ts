import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobMatches, jobPostings, jobSources } from "@/db/schema";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { createTestDb, seedApplication } from "@/test/pglite";
import { deleteSearch, getJobSearches, listSearches, MAX_SEARCHES, saveSearch } from "./job-searches";
import { listUsersWithSearch, runMatchingForUser } from "./jobs";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

const nc = { ...DEFAULT_JOB_CRITERIA, titleKeywords: ["software engineer"], requireAnyOf: [], includeRemote: false };
const data = { ...DEFAULT_JOB_CRITERIA, titleKeywords: ["data"], requireAnyOf: [], includeRemote: true };

describe("saved searches", () => {
  it("keeps up to five named ones, owner-scoped, and never loses the last", async () => {
    const me = (await seedApplication(t.db)).user.id;
    const other = (await seedApplication(t.db)).user.id;
    expect(await getJobSearches(t.db, me)).toEqual([DEFAULT_JOB_CRITERIA]);
    const first = await saveSearch(t.db, me, { name: "NC software", criteria: nc });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(await saveSearch(t.db, me, { name: "nc Software", criteria: data })).toMatchObject({ ok: false });
    expect(await saveSearch(t.db, me, { name: " ", criteria: data })).toMatchObject({ ok: false });
    expect(await saveSearch(t.db, other, { id: first.id, name: "mine", criteria: data })).toMatchObject({ ok: false });
    expect(await deleteSearch(t.db, me, first.id)).toBe(false);
    for (let i = 2; i <= MAX_SEARCHES; i++) expect(await saveSearch(t.db, me, { name: `s${i}`, criteria: data })).toMatchObject({ ok: true });
    expect(await saveSearch(t.db, me, { name: "six", criteria: data })).toMatchObject({ ok: false });
    expect(await saveSearch(t.db, me, { id: first.id, name: "NC", criteria: nc })).toMatchObject({ ok: true });
    expect((await listSearches(t.db, me)).map((s) => s.name)).toEqual(["NC", "s2", "s3", "s4", "s5"]);
    expect(await deleteSearch(t.db, other, first.id)).toBe(false);
    expect(await deleteSearch(t.db, me, first.id)).toBe(true);
    expect((await listUsersWithSearch(t.db)).filter((u) => u === me)).toHaveLength(1);
  });

  it("matches what any search fits", async () => {
    const me = (await seedApplication(t.db)).user.id;
    await saveSearch(t.db, me, { name: "a", criteria: nc });
    await saveSearch(t.db, me, { name: "b", criteria: data });
    const [source] = await t.db.insert(jobSources).values({ ats: "GREENHOUSE", slug: "union", label: "Union" }).returning();
    await t.db.insert(jobPostings).values(["Software Engineer", "Data Analyst", "Nurse"].map((title, i) => ({
      sourceId: source!.id, externalId: String(i), title, location: "Raleigh, NC", url: `https://example.com/${i}`, urlNormalized: `example.com/${i}`,
    })));
    expect(await runMatchingForUser(t.db, me, new Date())).toMatchObject({ matched: 2, added: 2 });
    expect(await t.db.select().from(jobMatches)).toHaveLength(2);
  });
});
