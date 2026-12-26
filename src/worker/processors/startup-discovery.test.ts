import pino from "pino";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/application-transitions";
import { addJobSource, listJobMatches, MAX_JOB_SOURCES, saveJobCriteria } from "@/db/jobs";
import { MAX_STARTUP_SOURCES, setAutoWatchStartups } from "@/db/startups";
import { listWatchCompanies, removeWatchCompany } from "@/db/watchlist";
import { jobSources, startupCompanies } from "@/db/schema";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { createTestDb, seedApplication } from "@/test/pglite";
import { runStartupDiscovery, YC_LIST_URL, type StartupDiscoveryDeps } from "./startup-discovery";

const DAY = 24 * 60 * 60_000;
const company = (slug: string, over: Record<string, unknown> = {}) => ({
  name: slug, slug, website: `https://${slug}.com`, all_locations: "Raleigh, NC, USA", regions: ["United States of America"],
  batch: "Winter 2024", status: "Active", isHiring: true, team_size: 5, industries: [], ...over,
});
const ashbyJobs = (token: string) => ({
  jobs: [{ id: "1", title: "Software Engineer", location: "Raleigh, NC", jobUrl: `https://jobs.ashbyhq.com/${token}/1` }],
});

let t: Awaited<ReturnType<typeof createTestDb>>;
let db: Db;
let now: Date;
let calls: string[];
let list: unknown[];
let boards: Record<string, () => Response>;

beforeEach(async () => {
  t = await createTestDb();
  db = t.db;
  now = new Date("2026-12-23T12:00:00Z");
  calls = [];
  list = [company("acme")];
  boards = { "https://api.ashbyhq.com/posting-api/job-board/acme": () => Response.json(ashbyJobs("acme")) };
});
afterEach(() => t.close());

function deps(over: Partial<StartupDiscoveryDeps> = {}): StartupDiscoveryDeps {
  return {
    db, log: pino({ level: "silent" }), now: () => now, sleep: async () => undefined, random: () => 0, jitterMs: 0, requestBudget: 100,
    fetch: async (url, init) => {
      expect(init?.redirect).toBe("error");
      if (url === YC_LIST_URL) return Response.json(list);
      if (url.includes("raw.githubusercontent.com")) return new Response("");
      calls.push(url);
      return boards[url.split("?")[0]!]?.() ?? new Response("", { status: 404 });
    },
    ...over,
  };
}
const state = async (slug: string) => (await db.select().from(startupCompanies).where(eq(startupCompanies.slug, slug)))[0]!;
const boardCalls = () => calls.filter((u) => !u.includes("/does-not-exist"));

async function userWithSearch() {
  const { user } = await seedApplication(t.db);
  await saveJobCriteria(db, user.id, DEFAULT_JOB_CRITERIA);
  return user.id;
}

describe("runStartupDiscovery", () => {
  it("shares a found board, tags its matches and suggests it to the right user only", async () => {
    const userId = await userWithSearch();
    const report = await runStartupDiscovery(deps(), false);
    expect(report).toMatchObject({ listed: 1, found: 1, none: 0, offered: 1 });
    expect(await state("acme")).toMatchObject({ outcome: "found", boardAts: "ASHBY", boardToken: "acme" });

    const matches = await listJobMatches(db, userId, undefined, 50, { startupOnly: true });
    expect(matches).toHaveLength(1);
    expect(matches[0]!.startup).toMatchObject({ source: "yc", batch: "W24", websiteHost: "acme.com" });
    expect(await listWatchCompanies(db, userId)).toEqual([expect.objectContaining({ token: "acme", suggested: true })]);

    const { user: other } = await seedApplication(t.db);
    expect(await listJobMatches(db, other.id, undefined, 50, { startupOnly: true })).toEqual([]);
    expect(await listWatchCompanies(db, other.id)).toEqual([]);
  });

  it("leaves ordinary matches untagged and out of the startup filter", async () => {
    const userId = await userWithSearch();
    await runStartupDiscovery(deps(), false);
    await db.delete(startupCompanies);
    expect(await listJobMatches(db, userId, undefined, 50, { startupOnly: true })).toEqual([]);
    expect((await listJobMatches(db, userId))[0]!.startup).toBeNull();
  });

  it("watches outright only when opted in, and not a removed company", async () => {
    const userId = await userWithSearch();
    await setAutoWatchStartups(db, userId, true);
    await runStartupDiscovery(deps(), false);
    const [watch] = await listWatchCompanies(db, userId);
    expect(watch).toMatchObject({ token: "acme", suggested: false, enabled: true });
    await removeWatchCompany(db, userId, watch!.id);
    await runStartupDiscovery(deps(), false);
    expect(await listWatchCompanies(db, userId)).toEqual([]);
  });

  it("rejects a Greenhouse board that names another company", async () => {
    boards = {
      "https://boards-api.greenhouse.io/v1/boards/acme/jobs": () =>
        Response.json({ jobs: [{ id: 1, title: "Software Engineer", absolute_url: "https://boards.greenhouse.io/acme/jobs/1" }] }),
      "https://boards-api.greenhouse.io/v1/boards/acme": () => Response.json({ name: "Zenith Dental" }),
    };
    expect(await runStartupDiscovery(deps(), false)).toMatchObject({ found: 0, none: 1 });
    expect(await db.select().from(jobSources).where(eq(jobSources.startup, true))).toEqual([]);
  });

  it("retries a miss monthly, not before, and reads the list weekly", async () => {
    boards = {};
    await runStartupDiscovery(deps(), false);
    expect(await state("acme")).toMatchObject({ outcome: "none" });
    const first = boardCalls().length;

    now = new Date(now.getTime() + DAY);
    expect(await runStartupDiscovery(deps(), false)).toMatchObject({ listed: 0, tried: 0 });
    expect(boardCalls()).toHaveLength(first);

    now = new Date(now.getTime() + 30 * DAY);
    expect(await runStartupDiscovery(deps(), false)).toMatchObject({ listed: 1, tried: 1 });
  });

  it("backs off errors, doubling", async () => {
    boards = { "https://api.ashbyhq.com/posting-api/job-board/acme": () => new Response("", { status: 500 }) };
    await runStartupDiscovery(deps(), false);
    expect(await state("acme")).toMatchObject({ outcome: "error", failures: 1, nextTryAt: new Date(now.getTime() + DAY) });
    now = new Date(now.getTime() + DAY);
    await runStartupDiscovery(deps(), false);
    expect(await state("acme")).toMatchObject({ failures: 2, nextTryAt: new Date(now.getTime() + 2 * DAY) });
  });

  it("stops at the request budget and resumes with the rest", async () => {
    boards = {};
    list = [company("one"), company("two"), company("three")];
    const report = await runStartupDiscovery(deps({ requestBudget: 6 }), false);
    expect(report.requests).toBeLessThanOrEqual(6);
    const untried = (await db.select().from(startupCompanies)).filter((c) => c.lastTriedAt === null);
    expect(untried.length).toBeGreaterThan(0);
    await runStartupDiscovery(deps(), false);
    expect((await db.select().from(startupCompanies)).every((c) => c.outcome === "none")).toBe(true);
  });

  it("leaves a rate limited host alone and keeps the company's turn", async () => {
    boards = { "https://boards-api.greenhouse.io/v1/boards/one/jobs": () => new Response("", { status: 429 }) };
    list = [company("one"), company("two"), company("three")];
    await runStartupDiscovery(deps(), false);
    expect(calls.filter((u) => u.includes("greenhouse")).length).toBeLessThanOrEqual(2);
    expect((await state("one")).lastTriedAt).toBeNull();
  });

  it("links a board already shared without asking for it, outside the startup count", async () => {
    await db.insert(jobSources).values({ ats: "LEVER", slug: "acme", label: "Acme" });
    expect(await runStartupDiscovery(deps(), false)).toMatchObject({ linked: 1, requests: 0 });
    expect(await db.select().from(jobSources).where(eq(jobSources.startup, true))).toEqual([]);
  });

  it("caps startup sources separately from the others", async () => {
    await db.insert(jobSources).values(Array.from({ length: MAX_JOB_SOURCES }, (_, i) => ({ ats: "LEVER" as const, slug: `x${i}`, label: `x${i}` })));
    expect(await runStartupDiscovery(deps(), false)).toMatchObject({ found: 1 });
    expect(await addJobSource(db, "lever:another")).toEqual({ kind: "limit" });

    await db.insert(jobSources).values(Array.from({ length: MAX_STARTUP_SOURCES - 1 }, (_, i) => ({ ats: "ASHBY" as const, slug: `s${i}`, label: `s${i}`, startup: true })));
    list = [company("acme"), company("beta")];
    calls = [];
    now = new Date(now.getTime() + 8 * DAY);
    expect(await runStartupDiscovery(deps(), false)).toMatchObject({ tried: 0, found: 0 });
    expect(calls).toEqual([]);
  });

  it("keeps the stored list when a download fails and drops companies that leave it", async () => {
    boards = {};
    await runStartupDiscovery(deps(), false);
    list = [];
    await runStartupDiscovery(deps(), true);
    expect((await state("acme")).active).toBe(true);
    list = [company("beta")];
    now = new Date(now.getTime() + DAY);
    await runStartupDiscovery(deps(), true);
    expect((await state("acme")).active).toBe(false);
  });
});
