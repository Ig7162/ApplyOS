import pino from "pino";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { listNotifications, saveFeedSettings } from "@/db/feed";
import { countJobSources, listDueSources, listJobMatches, saveJobCriteria, setMatchStatus, upsertPostings } from "@/db/jobs";
import { jobPostings, jobSources, notifications } from "@/db/schema";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { GITHUB_LISTS } from "@/domain/github-lists";
import type { NormalizedPosting } from "@/lib/ats-fetchers";
import { SIMPLIFY_LIST_URL } from "@/lib/simplify-fetch";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { runGithubLists } from "./github-lists";
import { runSimplifyFeed, type SimplifyFeedDeps } from "./simplify-feed";

let ctx: Awaited<ReturnType<typeof createTestDb>> | null = null;
let db: TestDb;
let userId: string;
let clock: Date;
const log = pino({ level: "silent" });
const later = (min: number) => void (clock = new Date(clock.getTime() + min * 60_000));
const [SPEEDY, ZAPPLY] = [GITHUB_LISTS[0]!.url, GITHUB_LISTS[1]!.url];

beforeEach(async () => {
  await ctx?.close();
  ctx = await createTestDb();
  db = ctx.db;
  clock = new Date("2026-12-23T12:00:00Z");
  userId = (await seedApplication(db)).user.id;
  await saveJobCriteria(db, userId, DEFAULT_JOB_CRITERIA);
});
afterAll(async () => ctx?.close());

const url = (id: number) => `https://jobs.lever.co/acme/${id}`;
const md = (...ids: (number | [number, string])[]) =>
  ["| Company | Role | Location | Posted | Apply |", "|---|---|---|---|---|",
    ...ids.map((i) => {
      const [id, age] = Array.isArray(i) ? i : [i, "0d"];
      return `| Acme | Software Engineer, New Grad ${id} | Raleigh, NC | ${age} | [Apply](${url(id)}/apply?utm_source=x) |`;
    })].join("\n");
const ok = (body: string, etag = '"1"') => new Response(body, { headers: { etag } });

function setup(pages: Record<string, () => Response>) {
  const runs: string[] = [];
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const d: SimplifyFeedDeps = {
    db, log, now: () => clock, intervalMs: 600_000, random: () => 0, alertScore: 70, autoQueueScore: 80,
    fetch: async (u, init) => { calls.push({ url: String(u), init }); return (pages[String(u)] ?? (() => new Response("", { status: 404 })))(); },
    enqueueRun: async (id) => void runs.push(id), mailer: null, mailFrom: "a@applyos.local",
  };
  return { d, runs, calls };
}
const open = async () => (await db.select().from(jobPostings)).filter((p) => p.closedAt === null);
const posting = (id: number): NormalizedPosting => ({
  externalId: String(id), title: "Software Engineer, New Grad", location: "Raleigh, NC", country: null, remote: null,
  url: url(id), urlNormalized: `jobs.lever.co/acme/${id}`, postedAt: clock, minYears: null,
});

describe("runGithubLists", () => {
  it("stores, matches and alerts once, tags the list, and stays outside the company source caps", async () => {
    const { d, runs } = setup({ [SPEEDY]: () => ok(md(1)), [ZAPPLY]: () => ok(md(1, [2, "1mo"])) });
    expect(await runGithubLists(d)).toMatchObject({ updated: 2, failed: 0, added: 2, alerts: 1 });
    later(10);
    expect((await runGithubLists(d)).alerts).toBe(0);
    expect(await open()).toHaveLength(2);
    const matches = await listJobMatches(db, userId);
    expect(matches.map((m) => [...m.lists].sort()).sort()).toEqual([["speedyapply", "zapplyjobs"], ["zapplyjobs"]]);
    expect(runs).toEqual([]);
    expect(await countJobSources(db)).toBe(0);
    expect(await listDueSources(db, clock, 0, 10)).toEqual([]);
  });

  it("queues only when the user opted in", async () => {
    await saveFeedSettings(db, userId, { emailAlerts: false, autoQueue: true });
    const { d, runs } = setup({ [SPEEDY]: () => ok(md(1)) });
    expect((await runGithubLists({ ...d, autoQueueScore: 0 })).autoQueued).toBe(1);
    expect(runs).toHaveLength(1);
  });

  it("only tags a role a board or SimplifyJobs already has, without a second alert", async () => {
    const [source] = await db.insert(jobSources).values({ ats: "LEVER", slug: "acme", label: "Acme Inc" }).returning({ id: jobSources.id });
    await upsertPostings(db, source!.id, [posting(1)], clock);
    const simplify = `<table><tr><th>Company</th><th>Role</th><th>Application</th></tr><tr><td>Acme</td><td>Software Engineer, New Grad</td><td><a href="${url(2)}">Apply</a></td></tr></table>`;
    const { d } = setup({ [SIMPLIFY_LIST_URL]: () => ok(simplify), [SPEEDY]: () => ok(md([1, "5d"], 2)) });
    await runSimplifyFeed(d);
    const before = (await db.select().from(notifications)).length;
    later(10);
    await runGithubLists(d);
    expect(await open()).toHaveLength(2);
    expect((await open()).map((p) => p.githubLists)).toEqual([["speedyapply"], ["speedyapply"]]);
    expect(await db.select().from(notifications)).toHaveLength(before);
  });

  it("hands its posting to SimplifyJobs when that lists the role later, keeping the user's choice", async () => {
    let simplify = "<table><tr><th>Company</th><th>Role</th><th>Application</th></tr><tr><td>B</td><td>Software Engineer</td><td><a href='https://jobs.lever.co/b/9'>a</a></td></tr></table>";
    const { d } = setup({ [SIMPLIFY_LIST_URL]: () => ok(simplify), [SPEEDY]: () => ok(md(1)) });
    await runGithubLists(d);
    const [match] = await listJobMatches(db, userId);
    await setMatchStatus(db, userId, [match!.matchId], "SAVED");
    simplify = simplify.replace("jobs.lever.co/b/9", "jobs.lever.co/acme/1");
    later(10);
    await runSimplifyFeed(d);
    const mine = await listJobMatches(db, userId);
    expect(await open()).toHaveLength(1);
    expect(mine).toMatchObject([{ status: "SAVED", source: "simplify", lists: ["speedyapply"] }]);
    expect(await db.select().from(notifications)).toHaveLength(1);
  });

  it("does not repeat a role the other list has under another address", async () => {
    const one = (link: string) => md().concat(`\n| Acme | Software Engineer, New Grad | Raleigh, NC | 0d | [Apply](${link}) |`);
    const { d } = setup({
      [SPEEDY]: () => ok(one("https://www.amazon.jobs/jobs/10636036/apply")),
      [ZAPPLY]: () => ok(one("https://www.amazon.jobs/en/jobs/10636036/software-engineer")),
    });
    await runGithubLists(d);
    expect((await open()).map((p) => p.githubLists)).toEqual([["speedyapply", "zapplyjobs"]]);
    expect(await db.select().from(notifications)).toHaveLength(1);
  });

  it("keeps each list's ETag, and one list failing does not stop the other", async () => {
    let speedy = () => ok(md(1), '"a"');
    const { d, calls } = setup({ [SPEEDY]: () => speedy(), [ZAPPLY]: () => new Response("", { status: 429, headers: { "retry-after": "3600" } }) });
    expect(await runGithubLists(d)).toMatchObject({ updated: 1, failed: 1 });
    speedy = () => new Response(null, { status: 304 });
    later(30);
    expect(await runGithubLists(d)).toMatchObject({ unchanged: 1, backingOff: 1 });
    expect(calls.filter((c) => c.url === ZAPPLY)).toHaveLength(1);
    expect(calls.at(-1)?.init?.headers).toMatchObject({ "if-none-match": '"a"' });
    expect((await open())[0]?.lastSeenAt).toEqual(clock);
  });

  it("closes what leaves speedyapply, and lets what rotates off zapplyjobs age out instead", async () => {
    let speedy = md(1, 2);
    let zapply = md(3, 4);
    const { d } = setup({ [SPEEDY]: () => ok(speedy), [ZAPPLY]: () => ok(zapply) });
    await runGithubLists(d);
    speedy = md(1);
    zapply = md(3);
    later(10);
    expect((await runGithubLists(d)).closed).toBe(1);
    expect((await open()).map((p) => p.urlNormalized.at(-1)).sort()).toEqual(["1", "3", "4"]);
  });

  it("does not keep a departed zapplyjobs role alive on 304", async () => {
    let zapply = () => ok(md(3, 4));
    const { d } = setup({ [ZAPPLY]: () => zapply() });
    await runGithubLists(d);
    const first = clock;
    zapply = () => ok(md(3));
    later(10);
    await runGithubLists(d);
    zapply = () => new Response(null, { status: 304 });
    later(10);
    await runGithubLists(d);
    const seen = new Map((await open()).map((p) => [p.urlNormalized.at(-1), p.lastSeenAt]));
    expect(seen.get("3")).toEqual(clock);
    expect(seen.get("4")).toEqual(first);
  });

  it("rejects a reading that is empty or far smaller than the last one", async () => {
    let body = md(...Array.from({ length: 30 }, (_, i) => i));
    const { d } = setup({ [SPEEDY]: () => ok(body) });
    await runGithubLists(d);
    for (const bad of ["<p>moved</p>", md(1, 2)]) {
      body = bad;
      later(24 * 60);
      expect((await runGithubLists(d)).updated).toBe(0);
    }
    expect(await open()).toHaveLength(30);
    expect((await listNotifications(db, userId)).items.length).toBeGreaterThan(0);
  });
});
