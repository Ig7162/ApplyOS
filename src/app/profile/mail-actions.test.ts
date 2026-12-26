import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saveDemoSettings } from "@/db/demo-mode";
import { getMailConnection, readMailCredentials, reencryptMailConnections } from "@/db/mail-connections";
import { mailConnections } from "@/db/schema";
import { loadVaultKeyring } from "@/lib/workday-crypto";
import { createTestDb, seedApplication } from "@/test/pglite";
import { connectMailAction, disconnectMailAction, getMailStatusAction, setMailEnabledAction, testMailAction } from "./mail-actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, queued: [] as string[] }));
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
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/queue-server", () => ({
  getResumeTailorQueue: () => ({ add: async (_name: string, data: { userId: string }) => void state.queued.push(data.userId) }),
}));

const keyring = loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "a".repeat(64) })!;
let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  vi.stubEnv("VAULT_ENCRYPTION_KEY", "a".repeat(64));
  t = await createTestDb();
  state.db = t.db;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.close();
});

const user = async () => (await seedApplication(t.db)).user.id;
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
};
const good = { address: "me@gmail.com", appPassword: "abcd efgh ijkl mnop" };

describe("verification inbox actions", () => {
  it("stores the password encrypted and bound to its owner, and never returns it", async () => {
    const mine = await user();
    const theirs = await user();
    state.userId = mine;
    expect(await connectMailAction({}, form(good))).toEqual({ ok: true });
    expect(state.queued).toEqual([mine]);
    const [row] = await t.db.select().from(mailConnections).where(eq(mailConnections.userId, mine));
    expect(JSON.stringify(row)).not.toContain("abcdefghijklmnop");
    expect((await readMailCredentials(t.db, mine, keyring))!.password).toBe("abcdefghijklmnop");
    expect(JSON.stringify([await getMailConnection(t.db, mine), await getMailStatusAction()])).not.toMatch(/password|abcd/i);
    // Another user's row cannot read this envelope.
    state.userId = theirs;
    await connectMailAction({}, form(good));
    await t.db.update(mailConnections).set({ password: row!.password }).where(eq(mailConnections.userId, theirs));
    expect(await readMailCredentials(t.db, theirs, keyring)).toBeNull();
  });

  it("touches only the caller's connection", async () => {
    const mine = await user();
    const theirs = await user();
    state.userId = mine;
    await connectMailAction({}, form(good));
    state.userId = theirs;
    expect(await testMailAction()).toMatchObject({ error: expect.any(String) });
    expect(await getMailStatusAction()).toBeNull();
    await setMailEnabledAction(form({ userId: mine }));
    await disconnectMailAction();
    expect(await getMailConnection(t.db, mine)).toMatchObject({ enabled: true });
    state.userId = mine;
    await setMailEnabledAction(form({}));
    expect((await getMailConnection(t.db, mine))!.enabled).toBe(false);
    await disconnectMailAction();
    expect(await getMailConnection(t.db, mine)).toBeNull();
    state.userId = "";
    await expect(connectMailAction({}, form(good))).rejects.toThrow("redirect");
  });

  it("refuses a bad password without echoing it, and changes nothing in demo mode", async () => {
    const mine = await user();
    state.userId = mine;
    const bad = await connectMailAction({}, form({ address: "me@gmail.com", appPassword: "hunter2-secret" }));
    expect(bad.error).toContain("16 letters");
    expect(JSON.stringify(bad)).not.toContain("hunter2");
    await saveDemoSettings(t.db, mine, { on: true });
    expect((await connectMailAction({}, form(good))).error).toContain("demo");
    expect(await getMailConnection(t.db, mine)).toBeNull();
  });

  it("re-encrypts under a new key", async () => {
    const mine = await user();
    state.userId = mine;
    await connectMailAction({}, form(good));
    const next = loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "b".repeat(64), VAULT_ENCRYPTION_KEY_PREVIOUS: "a".repeat(64) })!;
    expect((await reencryptMailConnections(t.db, next)).rotated).toBeGreaterThan(0);
    expect((await readMailCredentials(t.db, mine, next))!.password).toBe("abcdefghijklmnop");
  });
});
