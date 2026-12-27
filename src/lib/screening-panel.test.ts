import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Logger } from "pino";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { AiRuntime } from "@/worker/ai/session";
import { processScreeningPanel } from "@/worker/processors/screening-panel";
import { getScreeningView, requestScreening, SCREENINGS_PER_DAY } from "./screening-panel-service";
import { screeningKey } from "./screening-panel-store";

function fakeRedis() {
  const data = new Map<string, string>();
  return {
    data,
    get: async (k: string) => data.get(k) ?? null,
    set: async (k: string, v: string) => void data.set(k, v),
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
const ask = vi.fn(async () => ({
  ok: true as const,
  provider: "gemini" as const,
  text: JSON.stringify({ personas: [{ persona: "recruiter", verdict: "MAYBE", reasons: ["Short page"], suggestions: [] }] }),
}));
const ai = { createSession: () => ({ ask }) } as unknown as AiRuntime;

describe("mock screening panel", () => {
  it("keys the cache by user, application, attempt and resume version", () => {
    const ref = { userId: "u", applicationId: "a", attempt: 1, resumeVersion: "p-1" };
    const keys = [ref, { ...ref, userId: "v" }, { ...ref, attempt: 2 }, { ...ref, resumeVersion: "p-2" }].map(screeningKey);
    expect(new Set(keys).size).toBe(4);
  });

  it("runs once, caches, and is owner-scoped", async () => {
    const redis = fakeRedis();
    const mine = await seedApplication(db);
    const other = await seedApplication(db);
    const enqueue = vi.fn(async () => {});
    const d = { db, redis, keyring: null, enqueue };
    expect(await getScreeningView(db, redis, other.user.id, mine.app.id, null)).toBeNull();
    expect(await requestScreening(d, other.user.id, mine.app.id)).toBeNull();

    expect((await requestScreening(d, mine.user.id, mine.app.id))?.state).toBe("QUEUED");
    await requestScreening(d, mine.user.id, mine.app.id);
    expect(enqueue).toHaveBeenCalledTimes(1);
    await processScreeningPanel({ data: { userId: mine.user.id, applicationId: mine.app.id } }, { db, redis, ai, keyring: null, log });
    expect(await requestScreening(d, mine.user.id, mine.app.id)).toMatchObject({ state: "DONE", personas: [{ verdict: "MAYBE" }] });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("caps runs per user per day", async () => {
    const redis = fakeRedis();
    const { user, app } = await seedApplication(db);
    const enqueue = vi.fn(async () => {});
    const d = { db, redis, keyring: null, enqueue };
    const failed = async () => {
      const key = [...redis.data.keys()].find((k) => k.startsWith(`applyos:screening:${user.id}`));
      if (key) redis.data.set(key, JSON.stringify({ state: "FAILED", code: "FAILED" }));
    };
    for (let i = 0; i < SCREENINGS_PER_DAY; i++) {
      await requestScreening(d, user.id, app.id);
      await failed();
    }
    expect(await requestScreening(d, user.id, app.id)).toMatchObject({ state: "FAILED", code: "TOO_MANY_TODAY" });
    expect(enqueue).toHaveBeenCalledTimes(SCREENINGS_PER_DAY);
  });
});
