import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { candidateProfiles, userSettings } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { loadMyDetails } from "./my-details";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

describe("loadMyDetails", () => {
  it("reads only the owner's profile and applications", async () => {
    const mine = await seedApplication(db);
    const theirs = await seedApplication(db);
    await db.update(candidateProfiles).set({ baseResumeKey: "resumes/x/y.pdf" }).where(eq(candidateProfiles.userId, mine.user.id));

    const own = await loadMyDetails(db, mine.user.id, mine.app.id);
    expect(own.rows.find((r) => r.label === "Email")?.value).toBe(mine.user.email);
    expect(own).toMatchObject({ demo: false, hasResume: true, job: { company: "Acme", role: "Engineer" } });
    expect((await loadMyDetails(db, theirs.user.id, mine.app.id)).job).toBeNull();
  });

  it("holds nothing at all in demo mode", async () => {
    const mine = await seedApplication(db);
    await db.insert(userSettings).values({ userId: mine.user.id, demoMode: true });
    expect(await loadMyDetails(db, mine.user.id, mine.app.id)).toEqual({ demo: true, rows: [], hasResume: false, job: null });
  });
});
