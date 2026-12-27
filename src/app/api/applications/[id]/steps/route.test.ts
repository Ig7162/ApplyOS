import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedApplication } from "@/test/pglite";
import { GET } from "./route";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, subscribe: vi.fn(async () => undefined), disconnect: vi.fn(), create: vi.fn() }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({
  verifySession: async () => {
    if (!state.userId) throw new Error("redirect /login");
    return { userId: state.userId };
  },
}));
vi.mock("@/lib/env", () => ({ env: { REDIS_URL: "redis://test" } }));
vi.mock("@/lib/redis", () => ({
  createRedis: () => {
    state.create();
    return { subscribe: state.subscribe, on: () => undefined, disconnect: state.disconnect };
  },
}));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());
beforeEach(() => vi.clearAllMocks());

const get = (id: string, signal?: AbortSignal) =>
  GET(new Request("http://app/api", signal ? { signal } : {}), { params: Promise.resolve({ id }) });

describe("GET /api/applications/[id]/steps", () => {
  it("never subscribes for another user's application, a bad id or a signed-out request", async () => {
    const mine = await seedApplication(t.db);
    state.userId = (await seedApplication(t.db)).user.id;
    expect((await get(mine.app.id)).status).toBe(404);
    expect((await get("not-an-id")).status).toBe(404);
    state.userId = "";
    await expect(get(mine.app.id)).rejects.toThrow("redirect");
    expect(state.create).not.toHaveBeenCalled();
    expect(state.subscribe).not.toHaveBeenCalled();
  });

  it("subscribes to the owner's run channel and closes on disconnect", async () => {
    const mine = await seedApplication(t.db);
    state.userId = mine.user.id;
    const abort = new AbortController();
    const res = await get(mine.app.id, abort.signal);
    expect(res.headers.get("Content-Type")).toContain("text/event-stream");
    await vi.waitFor(() => expect(state.subscribe).toHaveBeenCalledWith(`applyos:run:${mine.app.id}:steps`));
    abort.abort();
    await res.text();
    expect(state.disconnect).toHaveBeenCalled();
  });
});
