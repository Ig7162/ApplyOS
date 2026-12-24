import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applications, workdayAccounts } from "@/db/schema";
import { transitionApplication } from "@/db/application-transitions";
import { createAuth } from "@/lib/auth-factory";
import { approveWorkdayChoice } from "@/lib/workday-approval";
import { loadVaultKeyring } from "@/lib/workday-crypto";
import { REVEAL_MAX_TRIES, revealWorkdayPassword } from "@/lib/workday-reveal";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { createWorkdayVault } from "@/worker/processors/workday-vault";
import {
  deleteWorkdayAccount, getWorkdayAccount, getWorkdayPrompt, listWorkdayAccounts, readWorkdayPassword,
  reencryptWorkdayAccounts, setWorkdayAliasEmail,
} from "./workday-accounts";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const HOST = "acme.wd1.myworkdayjobs.com";
const keyring = loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "a".repeat(64) })!;
const rotated = loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "b".repeat(64), VAULT_ENCRYPTION_KEY_PREVIOUS: "a".repeat(64) })!;

const vaultFor = (userId: string) => createWorkdayVault(db, userId, { company: "Acme", profileEmail: "me@example.com" }, keyring);

async function waiting() {
  const s = await seedApplication(db);
  await transitionApplication(db, { id: s.app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
  await transitionApplication(db, { id: s.app.id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "WORKDAY_ACCOUNT", metadata: { workdayTenant: HOST } });
  return s;
}

const fakeRedis = () => {
  const counts = new Map<string, number>();
  return {
    xadd: vi.fn(async () => "1-0"),
    expire: vi.fn(async () => 1),
    incr: vi.fn(async (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1).get(k)!),
    del: vi.fn(async (k: string) => Number(counts.delete(k))),
  };
};

describe("the vault", () => {
  it("stores only ciphertext, once per user and tenant, as PENDING_VERIFICATION", async () => {
    const { user } = await seedApplication(db);
    const creds = (await vaultFor(user.id).create(HOST))!;
    expect(creds.email).toBe("me@example.com");
    expect(await vaultFor(user.id).create(HOST)).toBeNull();
    const [row] = await db.select().from(workdayAccounts).where(eq(workdayAccounts.userId, user.id));
    expect(row!.status).toBe("PENDING_VERIFICATION");
    expect(JSON.stringify(row)).not.toContain(creds.password);
    expect(JSON.stringify(await listWorkdayAccounts(db, user.id))).not.toMatch(/envelope|"ct"/);
    expect(await vaultFor(user.id).credentials(HOST)).toEqual(creds);
  });

  it("moves between statuses and records sign-ins", async () => {
    const { user } = await seedApplication(db);
    const vault = vaultFor(user.id);
    await vault.create(HOST);
    for (const status of ["ACTIVE", "NEEDS_USER", "PENDING_VERIFICATION"] as const) {
      await vault.setStatus(HOST, status);
      expect((await vault.find(HOST))?.status).toBe(status);
    }
    const [row] = await db.select().from(workdayAccounts).where(eq(workdayAccounts.userId, user.id));
    expect(row!.lastSignInAt).not.toBeNull();
  });

  it("is invisible to another user", async () => {
    const a = await seedApplication(db);
    const b = await seedApplication(db);
    await vaultFor(a.user.id).create(HOST);
    const account = (await getWorkdayAccount(db, a.user.id, HOST))!;
    expect(await vaultFor(b.user.id).find(HOST)).toBeNull();
    expect(await vaultFor(b.user.id).credentials(HOST)).toBeNull();
    expect(await readWorkdayPassword(db, b.user.id, account.id, keyring)).toBeNull();
    expect(await deleteWorkdayAccount(db, b.user.id, account.id)).toBe(false);
    await vaultFor(b.user.id).setStatus(HOST, "ACTIVE");
    expect((await vaultFor(a.user.id).find(HOST))?.status).toBe("PENDING_VERIFICATION");
    expect(await deleteWorkdayAccount(db, a.user.id, account.id)).toBe(true);
  });

  it("uses the alias email when set, and rejects a non-email", async () => {
    const { user } = await seedApplication(db);
    await expect(setWorkdayAliasEmail(db, user.id, "nope")).rejects.toThrow();
    await setWorkdayAliasEmail(db, user.id, "jobs@example.com");
    expect((await vaultFor(user.id).create(HOST))?.email).toBe("jobs@example.com");
  });

  it("re-encrypts onto the new key", async () => {
    const { user } = await seedApplication(db);
    const creds = (await vaultFor(user.id).create(HOST))!;
    const account = (await getWorkdayAccount(db, user.id, HOST))!;
    expect((await reencryptWorkdayAccounts(db, rotated)).rotated).toBeGreaterThan(0);
    expect(await readWorkdayPassword(db, user.id, account.id, rotated)).toBe(creds.password);
    expect(await readWorkdayPassword(db, user.id, account.id, keyring)).toBeNull();
    // Back, so the other tests' key still reads everything.
    await reencryptWorkdayAccounts(db, loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "a".repeat(64), VAULT_ENCRYPTION_KEY_PREVIOUS: "b".repeat(64) })!);
  });
});

describe("approval", () => {
  it("sends the signal for the owner, with the tenant taken from the database", async () => {
    const { user, app } = await waiting();
    const redis = fakeRedis();
    expect(await approveWorkdayChoice(db, redis as never, { userId: user.id, applicationId: app.id, choice: "CREATE_ACCOUNT", keyring })).toEqual({ ok: true });
    const sent = JSON.parse((redis.xadd.mock.calls[0] as unknown as string[]).at(-1)!);
    expect(sent).toMatchObject({ kind: "CREATE_ACCOUNT", tenantHost: HOST, userId: user.id, actor: "USER", attempt: 0 });
  });

  it("rejects another user's application, a missing key, and choices that do not fit", async () => {
    const { user, app } = await waiting();
    const other = await seedApplication(db);
    const redis = fakeRedis();
    const ask = (userId: string, choice: "CREATE_ACCOUNT" | "USE_SAVED_ACCOUNT", k: typeof keyring | null = keyring) =>
      approveWorkdayChoice(db, redis as never, { userId, applicationId: app.id, choice, keyring: k });
    expect((await ask(other.user.id, "CREATE_ACCOUNT")).ok).toBe(false);
    expect((await ask(user.id, "CREATE_ACCOUNT", null)).ok).toBe(false);
    expect((await ask(user.id, "USE_SAVED_ACCOUNT")).ok).toBe(false);
    await vaultFor(user.id).create(HOST);
    expect((await ask(user.id, "CREATE_ACCOUNT")).ok).toBe(false);
    expect(redis.xadd).not.toHaveBeenCalled();
    expect(await getWorkdayPrompt(db, other.user.id, app.id)).toBeNull();
    await db.update(applications).set({ humanActionReason: "LOGIN_REQUIRED" }).where(eq(applications.id, app.id));
    expect(await getWorkdayPrompt(db, user.id, app.id)).toBeNull();
  });
});

describe("reveal", () => {
  it("needs the ApplyOS password (checked by Better Auth), is owner-scoped and rate limited", async () => {
    const auth = createAuth({ db, secret: "s".repeat(40), baseURL: "http://localhost:3000" });
    const signUp = async (email: string) => {
      const res = await auth.api.signUpEmail({ body: { email, password: "correct horse battery", name: "A" }, returnHeaders: true });
      const headers = new Headers({ cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
      return { id: res.response.user.id, verify: async (p: string) => (await auth.api.verifyPassword({ body: { password: p }, headers })).status };
    };
    const me = await signUp("reveal@example.com");
    const them = await signUp("reveal2@example.com");
    const creds = (await vaultFor(me.id).create(HOST))!;
    const account = (await getWorkdayAccount(db, me.id, HOST))!;
    const redis = fakeRedis();
    const reveal = (who: typeof me, applyosPassword: string) =>
      revealWorkdayPassword({ db, redis: redis as never, userId: who.id, accountId: account.id, applyosPassword, verify: who.verify, keyring });

    expect(await reveal(me, "wrong password here")).toMatchObject({ ok: false });
    expect((await getWorkdayAccount(db, me.id, HOST))!.passwordSeen).toBe(false);
    expect(await reveal(me, "correct horse battery")).toEqual({ ok: true, password: creds.password });
    expect((await getWorkdayAccount(db, me.id, HOST))!.passwordSeen).toBe(true);
    const theirs = await reveal(them, "correct horse battery");
    expect(theirs.ok).toBe(false);
    for (let i = 0; i < REVEAL_MAX_TRIES; i++) await reveal(me, "wrong password here");
    expect(await reveal(me, "correct horse battery")).toEqual({ ok: false, error: "Too many tries. Wait 15 minutes." });
  });
});
