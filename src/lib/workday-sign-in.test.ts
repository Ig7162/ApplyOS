import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { transitionApplication } from "@/db/application-transitions";
import { savePrepared } from "@/db/prepared";
import { setDailyRunCap } from "@/db/run-quota";
import { applications, workdayAccounts } from "@/db/schema";
import { createWorkdayAccount, getWorkdayAccount, setWorkdayAccountStatus } from "@/db/workday-accounts";
import type { WorkdayAccountStatus } from "@/domain/workday-account";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { loadVaultKeyring } from "./workday-crypto";
import { followSignIns, listSavedSignIns, signInToAll } from "./workday-sign-in";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

const keyring = loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "a".repeat(64) })!;
const ACME = "acme.wd5.myworkdayjobs.com";
const BETA = "beta.wd1.myworkdayjobs.com";
const GAMMA = "gamma.wd1.myworkdayjobs.com";

const fakeRedis = () => ({ xadd: vi.fn(async () => "1-0"), set: vi.fn(async () => "OK"), expire: vi.fn(async () => 1), del: vi.fn(async () => 1) });
const signalled = (redis: ReturnType<typeof fakeRedis>) => redis.xadd.mock.calls.map((c) => JSON.parse((c as unknown as string[]).at(-1)!) as { kind: string; tenantHost: string });

const account = async (userId: string, host: string, status: WorkdayAccountStatus) => {
  await createWorkdayAccount(db, userId, { tenantHost: host, company: host.split(".")[0]!, email: "a@example.test", password: "Aa1!aaaaaaaaaaaaaaaa" }, keyring);
  await setWorkdayAccountStatus(db, userId, host, status, new Date(Date.now() - 86_400_000));
};

async function at(userId: string, host: string, how: "waiting" | "parked", reason: "WORKDAY_ACCOUNT" | "LOGIN_REQUIRED" = "WORKDAY_ACCOUNT") {
  const s = await seedApplication(db, { company: host.split(".")[0]! });
  await db.update(applications).set({ userId }).where(eq(applications.id, s.app.id));
  await transitionApplication(db, { id: s.app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
  if (how === "waiting") {
    await transitionApplication(db, { id: s.app.id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason, metadata: { workdayTenant: host } });
  } else {
    await savePrepared(db, { userId, applicationId: s.app.id, attempt: 0, reason, humanTouched: false, tailoredResumeId: null, answers: [], needs: [], notes: [] }, null);
    await transitionApplication(db, { id: s.app.id, from: "RUNNING", to: "FAILED", actor: "WORKER", failureCode: "PREPARED", failureReason: "Prepared", metadata: { workdayTenant: host } });
  }
  return s.app.id;
}
const statusOf = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!.status;
const verified = (userId: string, host: string, now = new Date()) => setWorkdayAccountStatus(db, userId, host, "ACTIVE", now);

describe("listSavedSignIns", () => {
  it("groups the walls by employer with a saved account, for this user only", async () => {
    const { user } = await seedApplication(db);
    await account(user.id, ACME, "PENDING_VERIFICATION");
    await account(user.id, GAMMA, "NEEDS_USER");
    const parked = await at(user.id, ACME, "parked");
    const live = await at(user.id, ACME, "waiting");
    const stuck = await at(user.id, GAMMA, "parked", "LOGIN_REQUIRED");
    await at(user.id, BETA, "parked"); // No account saved: not this screen's.
    const list = await listSavedSignIns(db, user.id);
    expect(list.map((e) => [e.tenantHost, e.status, e.jobs.map((j) => j.applicationId), e.canStart])).toEqual([
      [ACME, "PENDING_VERIFICATION", [live, parked], true],
      [GAMMA, "NEEDS_USER", [stuck], false],
    ]);
    expect(await listSavedSignIns(db, (await seedApplication(db)).user.id)).toEqual([]);
  });
});

describe("signInToAll", () => {
  it("starts one run per employer, the rest only once the account signs in", async () => {
    const { user } = await seedApplication(db);
    await account(user.id, ACME, "ACTIVE");
    await account(user.id, BETA, "PENDING_VERIFICATION");
    await account(user.id, GAMMA, "NEEDS_USER");
    const a1 = await at(user.id, ACME, "parked");
    const a2 = await at(user.id, ACME, "parked");
    const b1 = await at(user.id, BETA, "waiting");
    const b2 = await at(user.id, BETA, "parked");
    const g1 = await at(user.id, GAMMA, "parked");
    const redis = fakeRedis();

    const out = await signInToAll(db, redis as never, { userId: user.id, keyring });
    expect(out).toMatchObject({ started: 2, following: 2, capped: 0, failed: 0, needsUser: ["gamma"] });
    expect(out.reopened.map((r) => r.id)).toEqual([a1]);
    expect(signalled(redis)).toEqual([expect.objectContaining({ kind: "USE_SAVED_ACCOUNT", tenantHost: BETA })]);
    expect([await statusOf(a1), await statusOf(a2), await statusOf(b1), await statusOf(b2), await statusOf(g1)]).toEqual(["QUEUED", "FAILED", "AWAITING_HUMAN", "FAILED", "FAILED"]);

    // ACTIVE from before the tap proves nothing: nobody follows yet. A second tap starts nothing more at that employer.
    expect((await followSignIns(db, redis as never, { keyring })).reopened).toEqual([]);
    expect((await signInToAll(db, redis as never, { userId: user.id, keyring })).reopened).toEqual([]);
    expect(await statusOf(a2)).toBe("FAILED");

    await verified(user.id, ACME);
    const next = await followSignIns(db, redis as never, { keyring });
    expect(next.reopened.map((r) => r.id)).toEqual([a2]);
    expect(await statusOf(b2)).toBe("FAILED");
    // Once.
    expect((await followSignIns(db, redis as never, { keyring })).reopened).toEqual([]);
  });

  it("stops at the daily run cap and picks the rest up later", async () => {
    const { user } = await seedApplication(db);
    await account(user.id, ACME, "PENDING_VERIFICATION");
    const a1 = await at(user.id, ACME, "parked");
    const a2 = await at(user.id, ACME, "parked");
    const a3 = await at(user.id, ACME, "parked");
    await setDailyRunCap(db, user.id, 2);
    const redis = fakeRedis();
    expect((await signInToAll(db, redis as never, { userId: user.id, keyring })).reopened.map((r) => r.id)).toEqual([a1]);
    await verified(user.id, ACME);
    expect((await followSignIns(db, redis as never, { keyring })).reopened.map((r) => r.id)).toEqual([a2]);
    expect(await statusOf(a3)).toBe("FAILED");
    await setDailyRunCap(db, user.id, 10);
    expect((await followSignIns(db, redis as never, { keyring })).reopened.map((r) => r.id)).toEqual([a3]);
    expect(await statusOf(a1)).toBe("QUEUED");
  });

  it("does nothing without a vault key, and forgets a follow after 14 days or a failed account", async () => {
    const { user } = await seedApplication(db);
    await account(user.id, ACME, "PENDING_VERIFICATION");
    await at(user.id, ACME, "parked");
    const a2 = await at(user.id, ACME, "parked");
    const redis = fakeRedis();
    expect(await signInToAll(db, redis as never, { userId: user.id, keyring: null })).toMatchObject({ started: 0, reopened: [] });
    await signInToAll(db, redis as never, { userId: user.id, keyring });
    const later = new Date(Date.now() + 15 * 86_400_000);
    await verified(user.id, ACME, later);
    expect((await followSignIns(db, redis as never, { keyring, now: later })).reopened).toEqual([]);
    expect(await statusOf(a2)).toBe("FAILED");
    const [row] = await db.select().from(workdayAccounts).where(and(eq(workdayAccounts.userId, user.id), eq(workdayAccounts.tenantHost, ACME)));
    expect(row!.followRequestedAt).toBeNull();
    expect((await getWorkdayAccount(db, user.id, ACME))!.status).toBe("ACTIVE");
  });
});
