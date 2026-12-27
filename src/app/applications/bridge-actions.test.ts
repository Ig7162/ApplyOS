import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { jobPostings, jobSources } from "@/db/schema";
import { listWatchCompanies } from "@/db/watchlist";
import { createTestDb, seedApplication } from "@/test/pglite";

const mocks = vi.hoisted(() => ({ verifySession: vi.fn(), db: { current: null as unknown } }));
vi.mock("@/lib/session", () => ({ verifySession: mocks.verifySession }));
vi.mock("@/db", () => ({
  db: new Proxy({}, { get: (_t, key) => Reflect.get(mocks.db.current as object, key) }),
}));
vi.mock("@/lib/queue-server", () => ({ getJobFeedQueue: () => ({}) }));
vi.mock("@/queue/enqueue", () => ({ enqueueJobFeedNow: vi.fn() }));

const { findOnCompanySiteAction, watchFromBridgeAction } = await import("./bridge-actions");

let ctx: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  ctx = await createTestDb();
  mocks.db.current = ctx.db;
});
afterAll(async () => ctx.close());

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
};

describe("bridge actions", () => {
  it("require a session before doing anything", async () => {
    mocks.verifySession.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(findOnCompanySiteAction({}, form({ company: "Acme", title: "Engineer" }))).rejects.toThrow("NEXT_REDIRECT");
    await expect(watchFromBridgeAction({}, form({ ats: "GREENHOUSE", token: "acme" }))).rejects.toThrow("NEXT_REDIRECT");
  });

  it("answers from the stored job lists, matching the company name loosely", async () => {
    mocks.verifySession.mockResolvedValue({ userId: "unused" });
    const [source] = await ctx.db.insert(jobSources).values({ ats: "ASHBY", slug: "bluesky", label: "Blue Sky" }).returning();
    await ctx.db.insert(jobPostings).values({
      sourceId: source!.id, externalId: "1", title: "Software Engineer", url: "https://jobs.ashbyhq.com/bluesky/1", urlNormalized: "jobs.ashbyhq.com/bluesky/1",
    });
    const state = await findOnCompanySiteAction({}, form({ company: "Blue Sky Technologies, Inc.", title: "Software Engineer" }));
    expect(state.result).toMatchObject({ kind: "found", matches: [{ url: "https://jobs.ashbyhq.com/bluesky/1" }] });
  });

  it("watches only for the signed-in user", async () => {
    const a = await seedApplication(ctx.db);
    const b = await seedApplication(ctx.db);
    mocks.verifySession.mockResolvedValue({ userId: a.user.id });
    expect((await watchFromBridgeAction({}, form({ ats: "GREENHOUSE", token: "acme", userId: b.user.id }))).message).toBe("Watching acme.");
    expect(await listWatchCompanies(ctx.db, a.user.id)).toHaveLength(1);
    expect(await listWatchCompanies(ctx.db, b.user.id)).toHaveLength(0);
  });
});
