import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { applications } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import { collectDigestFacts } from "./improvement-queries";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

it("returns hosts and codes only, within the window", async () => {
  const { app, user } = await seedApplication(t.db);
  await t.db.update(applications).set({ jobUrlNormalized: "https://jobs.lever.co/acme/1?team=x" }).where(eq(applications.id, app.id));
  const facts = await collectDigestFacts(t.db, new Date(Date.now() - 60_000));
  expect(facts.applications).toHaveLength(1);
  expect(Object.keys(facts.applications[0] ?? {}).sort()).toEqual(["ats", "failureCode", "host", "humanReason", "id"]);
  expect(facts.applications[0]?.host).toBe("jobs.lever.co");
  expect(facts.privateTerms).toContain(user.email);
  expect((await collectDigestFacts(t.db, new Date(Date.now() + 60_000))).applications).toEqual([]);
});
