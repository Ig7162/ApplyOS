import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { saveDemoSettings } from "@/db/demo-mode";
import { applications, users } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import { deleteAccountAction } from "./actions";

const PASSWORD = "correct horse battery";

/** Only what deleting an account asks of Redis. */
class FakeRedis {
  values = new Map<string, string>();
  down = false;
  heartbeat = false;
  async incr(key: string) {
    if (this.down) throw new Error("down");
    const n = Number(this.values.get(key) ?? 0) + 1;
    this.values.set(key, String(n));
    return n;
  }
  expire = async () => 1;
  get = async (key: string) => this.values.get(key) ?? null;
  set = async (key: string, value: string) => void this.values.set(key, value);
  exists = async () => (this.heartbeat ? 1 : 0);
  xadd = vi.fn(async () => "1-0");
  publish = async () => 1;
  del = async (...keys: string[]) => keys.filter((k) => this.values.delete(k)).length;
  scan = async () => ["0", [...this.values.keys()]] as const;
}

const state = vi.hoisted(() => ({ user: { userId: "", email: "" }, db: undefined as unknown, redis: undefined as unknown, deleteUser: vi.fn(), signOut: vi.fn() }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({
  verifySession: async () => {
    if (!state.user.userId) throw new Error("redirect /login");
    return state.user;
  },
}));
vi.mock("@/lib/queue-server", () => ({ getRedis: () => state.redis }));
vi.mock("@/lib/storage-server", () => ({ getStorage: () => ({ deleteUser: state.deleteUser }) }));
vi.mock("@/lib/auth", () => ({
  getAuth: () => ({ api: { verifyPassword: async ({ body }: { body: { password: string } }) => ({ status: body.password === "correct horse battery" }), signOut: state.signOut } }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

let t: Awaited<ReturnType<typeof createTestDb>>;
let redis: FakeRedis;
beforeAll(async () => {
  vi.stubEnv("OPS_ADMIN_EMAILS", "");
  t = await createTestDb();
  state.db = t.db;
  // The first account looks after the server; the others are the testers.
  await seedApplication(t.db);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.close();
});
beforeEach(() => {
  redis = new FakeRedis();
  state.redis = redis;
  state.deleteUser.mockReset();
  state.signOut.mockReset();
});

async function signedIn() {
  const s = await seedApplication(t.db);
  state.user = { userId: s.user.id, email: s.user.email };
  return { userId: s.user.id, email: s.user.email, appId: s.app.id };
}
const press = (email: string, password: string) => {
  const data = new FormData();
  data.set("email", email);
  data.set("password", password);
  return deleteAccountAction({}, data);
};
const exists = async (userId: string) => (await t.db.select().from(users).where(eq(users.id, userId))).length === 1;

describe("deleting an account", () => {
  it("needs the right email and the password", async () => {
    const me = await signedIn();
    expect(await press("someone@else.com", PASSWORD)).toEqual({ error: "That isn't this account's email." });
    expect(await press(me.email, "wrong")).toEqual({ error: "That isn't your ApplyOS password." });
    expect(await press(me.email, "")).toEqual({ error: "Enter your email and your ApplyOS password." });
    expect(await exists(me.userId)).toBe(true);
    expect(state.deleteUser).not.toHaveBeenCalled();
  });

  it("stops after five wrong passwords, and does nothing when tries cannot be counted", async () => {
    const me = await signedIn();
    for (let i = 0; i < 5; i++) await press(me.email, "wrong");
    expect(await press(me.email, PASSWORD)).toEqual({ error: "Too many tries. Wait 15 minutes." });
    redis.down = true;
    expect((await press(me.email, PASSWORD)).error).toMatch(/still here/);
    expect(await exists(me.userId)).toBe(true);
  });

  it("deletes the account, its files and its cached keys, then signs out", async () => {
    const me = await signedIn();
    const other = await seedApplication(t.db);
    redis.values.set(`applyos:brief:app:${me.userId}:${me.appId}`, "x");
    redis.values.set(`applyos:run:${me.appId}:steps`, "x");
    redis.values.set(`applyos:ai:${other.user.id}:1`, "x");
    redis.values.set("applyos:ops:status", "x");
    await expect(press(` ${me.email.toUpperCase()} `, PASSWORD)).rejects.toThrow("redirect /login?deleted=1");
    expect(await exists(me.userId)).toBe(false);
    expect(await exists(other.user.id)).toBe(true);
    expect(state.deleteUser).toHaveBeenCalledWith(me.userId);
    expect(state.signOut).toHaveBeenCalled();
    expect([...redis.values.keys()].sort()).toEqual([`applyos:ai:${other.user.id}:1`, "applyos:ops:status"]);
  });

  it("stops a job that is being filled first, and deletes once it has ended", async () => {
    const me = await signedIn();
    await t.db.update(applications).set({ status: "RUNNING", startedAt: new Date(), attemptCount: 1 }).where(eq(applications.id, me.appId));
    redis.heartbeat = true;
    expect((await press(me.email, PASSWORD)).error).toMatch(/^Nothing is deleted yet\. ApplyOS is stopping a job/);
    expect(redis.xadd).toHaveBeenCalledOnce();
    expect(await exists(me.userId)).toBe(true);
    // No worker any more: the run is ended here and the account can go.
    redis = new FakeRedis();
    state.redis = redis;
    await expect(press(me.email, PASSWORD)).rejects.toThrow("redirect");
    expect(await exists(me.userId)).toBe(false);
  });

  it("keeps the account when a file cannot be removed", async () => {
    const me = await signedIn();
    state.deleteUser.mockRejectedValue(new Error("disk"));
    expect((await press(me.email, PASSWORD)).error).toMatch(/still here/);
    expect(await exists(me.userId)).toBe(true);
  });

  it("is refused in demo mode, signed out, and for the account that looks after the server", async () => {
    const me = await signedIn();
    await saveDemoSettings(t.db, me.userId, { on: true });
    expect(await press(me.email, PASSWORD)).toEqual({ error: "Turn off demo mode first." });
    await saveDemoSettings(t.db, me.userId, { on: false });
    vi.stubEnv("OPS_ADMIN_EMAILS", me.email);
    expect((await press(me.email, PASSWORD)).error).toMatch(/looks after the server/);
    vi.stubEnv("OPS_ADMIN_EMAILS", "");
    state.user = { userId: "", email: "" };
    await expect(press(me.email, PASSWORD)).rejects.toThrow("redirect /login");
    expect(await exists(me.userId)).toBe(true);
  });
});
