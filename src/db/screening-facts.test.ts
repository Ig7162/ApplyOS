import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, seedApplication } from "@/test/pglite";
import { applications } from "./schema";
import { getAppliedCompanyKeys, getJobOrigin } from "./screening-facts";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});

describe("screening facts", () => {
  it("lists other applications' companies for this user only; a pasted link is the company's site", async () => {
    const mine = await seedApplication(ctx.db);
    await seedApplication(ctx.db, { company: "Elsewhere" });
    expect(await getAppliedCompanyKeys(ctx.db, mine.user.id, mine.app.id)).toEqual(new Set());
    await ctx.db.insert(applications).values({
      userId: mine.user.id,
      candidateProfileId: mine.profile.id,
      jobUrl: "http://fixtures/job/second",
      jobUrlNormalized: "fixtures/job/second",
      company: "Globex, Inc.",
      role: "Engineer",
    });
    expect([...(await getAppliedCompanyKeys(ctx.db, mine.user.id, mine.app.id))]).toEqual(["globex"]);
    expect(await getJobOrigin(ctx.db, mine.user.id, mine.app.id)).toBe("company_site");
  });
});
