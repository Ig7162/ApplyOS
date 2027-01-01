import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobMatches, jobPostings, jobSources, userSettings } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { searchOwn } from "./search";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

describe("searchOwn", () => {
  it("finds the user's own applications and matched jobs by company or title, and nobody else's", async () => {
    const mine = await seedApplication(db, { company: "Globex", role: "Backend Engineer" });
    const theirs = await seedApplication(db, { company: "Globex", role: "Backend Engineer" });
    const [source] = await db.insert(jobSources).values({ ats: "GREENHOUSE", slug: "initech", label: "Initech" }).returning();
    const [posting] = await db.insert(jobPostings).values({ sourceId: source!.id, externalId: "1", url: "https://x.example.com/1", urlNormalized: "x.example.com/1", title: "Platform Engineer" }).returning();
    const [match] = await db.insert(jobMatches).values({ userId: mine.user.id, postingId: posting!.id, score: 50 }).returning();

    expect((await searchOwn(db, mine.user.id, "glob")).map((h) => h.href)).toEqual([`/applications/${mine.app.id}/live`]);
    expect(await searchOwn(db, mine.user.id, "initech")).toEqual([{ group: "Jobs", href: `/jobs?match=${match!.id}`, title: "Platform Engineer", detail: "Initech" }]);
    expect(await searchOwn(db, theirs.user.id, "initech")).toEqual([]);
    expect(await searchOwn(db, mine.user.id, "%%")).toEqual([]);
  });

  it("masks names in demo mode", async () => {
    const mine = await seedApplication(db, { company: "Globex", role: "Engineer for sam@real.example.org" });
    await db.insert(userSettings).values({ userId: mine.user.id, demoMode: true });
    const [hit] = await searchOwn(db, mine.user.id, "globex");
    expect(hit!.detail + hit!.title).not.toContain("sam@real.example.org");
  });
});
