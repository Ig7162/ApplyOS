import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import pino from "pino";
import { jobMatches, jobPostings, jobSources } from "@/db/schema";
import { saveJobCriteria } from "@/db/jobs";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { runJobSync, type JobSyncDeps } from "./job-sync";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let clock = new Date("2026-12-20T12:00:00Z");

function deps(handler: (url: string) => Response): JobSyncDeps {
  return {
    db, log: pino({ level: "silent" }), now: () => clock, sleep: async () => undefined, minAgeMs: 5 * 60 * 60_000, gapMs: 0, maxSourcesPerRun: 1000,
    fetcher: { fetch: async (url) => handler(url), now: () => clock },
  };
}

describe("runJobSync", () => {
  it("reads sources, records failures without stopping, matches users, and skips fresh sources next time", async () => {
    const { user } = await seedApplication(db);
    await saveJobCriteria(db, user.id, DEFAULT_JOB_CRITERIA);

    const handler = (url: string): Response => {
      if (url.includes("/boards/stripe/jobs")) {
        return json({ jobs: [
          { id: 7, title: "Software Engineer, New Grad", absolute_url: "https://boards.greenhouse.io/stripe/jobs/7", location: { name: "Raleigh, NC" }, content: "No experience needed" },
          { id: 8, title: "Software Engineer", absolute_url: "https://boards.greenhouse.io/stripe/jobs/8", location: { name: "Raleigh, NC" }, content: "&lt;p&gt;5+ years of experience&lt;/p&gt;" },
        ] });
      }
      return json({}, 404);
    };

    const first = await runJobSync(deps(handler), false);
    expect(first.ok).toBe(1);
    expect(first.failed).toBe(first.sources - 1);
    expect(first.users).toBe(1);

    const [stripe] = await db.select().from(jobSources).where(eq(jobSources.slug, "stripe"));
    expect(stripe).toMatchObject({ lastErrorCode: null, openJobCount: 2, consecutiveFailures: 0 });
    const [broken] = await db.select().from(jobSources).where(eq(jobSources.slug, "airbnb"));
    expect(broken).toMatchObject({ lastErrorCode: "NOT_FOUND", consecutiveFailures: 1 });

    const postings = await db.select().from(jobPostings).where(eq(jobPostings.sourceId, stripe!.id));
    expect(postings.map((p) => p.minYears).sort()).toEqual([5, null]);
    const matches = await db.select().from(jobMatches).where(eq(jobMatches.userId, user.id));
    expect(matches).toHaveLength(1);

    // Nothing is due right after a run, but a forced refresh reads everything again.
    expect((await runJobSync(deps(handler), false)).sources).toBe(0);
    expect((await runJobSync(deps(handler), true)).sources).toBeGreaterThan(40);
  });

  it("closes a posting that disappears from a complete list", async () => {
    clock = new Date("2026-12-21T12:00:00Z");
    const handler = (url: string): Response =>
      url.includes("/boards/stripe/jobs")
        ? json({ jobs: [{ id: 7, title: "Software Engineer, New Grad", absolute_url: "https://boards.greenhouse.io/stripe/jobs/7", location: { name: "Raleigh, NC" } }] })
        : json({}, 404);
    await runJobSync(deps(handler), true);
    const [stripe] = await db.select().from(jobSources).where(eq(jobSources.slug, "stripe"));
    const rows = await db.select().from(jobPostings).where(eq(jobPostings.sourceId, stripe!.id));
    expect(rows.find((r) => r.externalId === "8")?.closedAt).not.toBeNull();
    expect(rows.find((r) => r.externalId === "7")?.closedAt).toBeNull();
  });
});
