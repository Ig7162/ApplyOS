import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Logger } from "pino";
import * as schema from "@/db/schema";
import { processCompanyBrief } from "@/worker/processors/company-brief";
import type { AiRuntime } from "@/worker/ai/session";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { BRIEFS_PER_HOUR, getBriefView, requestBrief } from "./company-brief-service";
import { BRIEF_TTL_S, readBrief, writeBrief } from "./company-brief-store";

function fakeRedis() {
  const data = new Map<string, string>();
  const ttls = new Map<string, number>();
  return {
    data, ttls,
    get: async (k: string) => data.get(k) ?? null,
    set: async (k: string, v: string, _m: "EX", s: number) => void (data.set(k, v), ttls.set(k, s)),
    incr: async (k: string) => {
      const n = Number(data.get(k) ?? 0) + 1;
      data.set(k, String(n));
      return n;
    },
    expire: async () => 1,
  };
}

let db: TestDb;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());

const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() } as unknown as Logger;
const ask = vi.fn(async () => ({ ok: true as const, provider: "gemini" as const, text: JSON.stringify({ whatTheyBuild: "Acme builds a checkout product." }) }));
const ai = { createSession: () => ({ ask }) } as unknown as AiRuntime;
const page = `Acme builds a checkout product for shops. ${"Shops use it every day. ".repeat(8)}`;

describe("company brief", () => {
  it("reads only through the reader, caches for 7 days and reuses the company half", async () => {
    const redis = fakeRedis();
    const first = await seedApplication(db, { jobUrl: "https://acme.com/jobs/1", jobUrlNormalized: "acme.com/jobs/1" });
    const [second] = await db
      .insert(schema.applications)
      .values({ userId: first.user.id, candidateProfileId: first.profile.id, jobUrl: "https://acme.com/jobs/2", jobUrlNormalized: "acme.com/jobs/2", company: "Acme", role: "Engineer II" })
      .returning();
    const fetchText = vi.fn(async (url: string) => {
      if (!url.startsWith("https://r.jina.ai/https://acme.com/")) throw new Error(url);
      return page;
    });
    const deps = { db, redis, ai, fetcher: { fetchText }, log };
    await processCompanyBrief({ data: { userId: first.user.id, applicationId: first.app.id } }, deps);
    const done = await readBrief(redis, first.user.id, first.app.id);
    expect(done).toMatchObject({ state: "DONE", company: { whatTheyBuild: "Acme builds a checkout product.", sources: ["acme.com"] } });
    expect([...redis.ttls.values()]).toEqual([BRIEF_TTL_S, BRIEF_TTL_S]);

    expect(await getBriefView(db, redis, first.user.id, second!.id)).toMatchObject({ state: "NONE", role: null, company: { sources: ["acme.com"] } });
    fetchText.mockClear();
    await processCompanyBrief({ data: { userId: first.user.id, applicationId: second!.id } }, deps);
    // Only the posting link is read again; the company's pages come from the cache.
    expect(fetchText.mock.calls.map(([u]) => u)).toEqual(["https://r.jina.ai/https://acme.com/jobs/2"]);
    expect(JSON.stringify([...vi.mocked(log.warn).mock.calls, ...vi.mocked(log.error).mock.calls])).not.toContain("checkout");
  });

  it("is owner-scoped", async () => {
    const redis = fakeRedis();
    const mine = await seedApplication(db);
    const other = await seedApplication(db);
    await writeBrief(redis, mine.user.id, mine.app.id, { state: "QUEUED" });
    const enqueue = vi.fn(async () => {});
    expect(await getBriefView(db, redis, other.user.id, mine.app.id)).toBeNull();
    expect(await requestBrief({ db, redis, enqueue }, other.user.id, mine.app.id)).toBeNull();
    ask.mockClear();
    await processCompanyBrief({ data: { userId: other.user.id, applicationId: mine.app.id } }, { db, redis, ai, fetcher: null, log });
    expect(enqueue).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });

  it("rate limits per user and does not enqueue twice", async () => {
    const redis = fakeRedis();
    const { user, app } = await seedApplication(db);
    const enqueue = vi.fn(async () => {});
    const request = () => requestBrief({ db, redis, enqueue }, user.id, app.id);
    expect((await request())?.state).toBe("QUEUED");
    await request();
    expect(enqueue).toHaveBeenCalledTimes(1);
    for (let i = 1; i < BRIEFS_PER_HOUR; i++) {
      await writeBrief(redis, user.id, app.id, { state: "FAILED", code: "FAILED" });
      await request();
    }
    await writeBrief(redis, user.id, app.id, { state: "FAILED", code: "FAILED" });
    expect(await request()).toMatchObject({ state: "FAILED", code: "TOO_MANY_THIS_HOUR" });
    expect(enqueue).toHaveBeenCalledTimes(BRIEFS_PER_HOUR);
  });

  it("says so when nothing can be read", async () => {
    const redis = fakeRedis();
    const { user, app } = await seedApplication(db);
    await processCompanyBrief({ data: { userId: user.id, applicationId: app.id } }, { db, redis, ai, fetcher: null, log });
    expect(await readBrief(redis, user.id, app.id)).toEqual({ state: "FAILED", code: "NO_SOURCES" });
  });
});
