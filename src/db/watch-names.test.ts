import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { createTestDb, type TestDb } from "@/test/pglite";
import { watchNames } from "./watch-names";

let testDb: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
const row = (id: string, token: string, name = token, ats = "ASHBY" as const) => ({ id, ats, token, name });

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await db.insert(schema.jobSources).values([
    { ats: "ASHBY", slug: "labelled", label: "Labelled Robotics" },
    { ats: "ASHBY", slug: "unlabelled", label: "unlabelled" },
  ]);
  await db.insert(schema.startupCompanies).values({
    source: "yc", slug: "st", name: "Startup Nine", industries: [], priority: 0, listedAt: new Date(), boardAts: "ASHBY", boardToken: "st9",
  });
  const [list] = await db.insert(schema.jobSources).values({ ats: "SIMPLIFY", slug: "new-grad", label: "SimplifyJobs" }).returning();
  const url = "https://jobs.ashbyhq.com/agent_dyn/123";
  await db.insert(schema.jobPostings).values({ sourceId: list!.id, externalId: "1", title: "Engineer", url, urlNormalized: url, company: "Agent Dynamics" });
  const other = "https://jobs.ashbyhq.com/agentxdyn/9";
  await db.insert(schema.jobPostings).values({ sourceId: list!.id, externalId: "2", title: "Engineer", url: other, urlNormalized: other, company: "Someone Else" });
});
afterAll(() => testDb.close());

describe("the name a watched company is shown by", () => {
  it("takes the first name stored data actually holds, else a tidied slug", async () => {
    const names = await watchNames(db, [
      row("1", "seeded", "Seeded Co"),
      row("2", "labelled"),
      row("3", "st9"),
      row("4", "agent_dyn"),
      row("5", "unlabelled"),
      row("6", "asteraearlycareer2027"),
    ]);
    expect([...names.values()]).toEqual(["Seeded Co", "Labelled Robotics", "Startup Nine", "Agent Dynamics", "Unlabelled", "Astera"]);
  });
});
