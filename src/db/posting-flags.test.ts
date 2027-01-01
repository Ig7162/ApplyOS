import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applications, applicationTailoring, jobPostings, jobSources } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import { flagsByUrl, flagsForApplications } from "./posting-flags";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

describe("posting flags", () => {
  it("labels a long-open role and a post that asks for money, owner-scoped", async () => {
    const now = new Date("2027-01-01T00:00:00Z");
    const me = await seedApplication(t.db);
    const other = await seedApplication(t.db);
    const [source] = await t.db.insert(jobSources).values({ ats: "GREENHOUSE", slug: "ghost", label: "Ghost" }).returning();
    await t.db.insert(jobPostings).values({
      sourceId: source!.id, externalId: "1", title: "Engineer", url: "https://example.com/g", urlNormalized: "example.com/g",
      firstSeenAt: new Date(now.getTime() - 90 * 86_400_000),
    });
    expect((await flagsByUrl(t.db, ["example.com/g", "example.com/none"], now)).get("example.com/g")).toEqual({ ghost: "Open for 90 days.", caution: null });

    await t.db.update(applications).set({ jobUrlNormalized: "example.com/g" }).where(eq(applications.id, me.app.id));
    await t.db.insert(applicationTailoring).values({ applicationId: me.app.id, userId: me.user.id, postingText: "You must pay a $40 fee first." });
    expect((await flagsForApplications(t.db, me.user.id, [me.app.id], now)).get(me.app.id)).toEqual({
      ghost: "Open for 90 days.", caution: "Be careful: it may ask you to pay up front.",
    });
    expect((await flagsForApplications(t.db, other.user.id, [me.app.id], now)).size).toBe(0);
  });
});
