import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applications, workdayAccounts } from "@/db/schema";
import { transitionApplication } from "@/db/application-transitions";
import { savePrepared } from "@/db/prepared";
import { approveAccounts, approveSiteChoice, listAccountApprovals } from "@/lib/site-approval";
import { loadVaultKeyring } from "@/lib/workday-crypto";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { createSiteVault, getPreparedSiteAccountPrompt, getSiteAccountPrompt } from "./site-accounts";
import { readWorkdayPassword } from "./workday-accounts";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const keyring = loadVaultKeyring({ VAULT_ENCRYPTION_KEY: "a".repeat(64) })!;
const redisStub = () => {
  const redis = { xadd: vi.fn(async () => "1-0"), expire: vi.fn(async () => 1), set: vi.fn(async () => "OK"), del: vi.fn(async () => 1), multi: vi.fn() };
  const chain = { xadd: (...a: unknown[]) => (redis.xadd(...(a as [])), chain), expire: () => chain, exec: async () => [] };
  redis.multi.mockReturnValue(chain);
  return redis;
};

async function waiting(host: string | null, system = "generic", userId?: string) {
  const seeded = await seedApplication(db, userId ? { userId } : {});
  const id = seeded.app.id;
  await transitionApplication(db, { id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
  await transitionApplication(db, {
    id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "LOGIN_REQUIRED", message: "This site needs an account.",
    ...(host ? { metadata: { accountHost: host, accountSystem: system } } : {}),
  });
  return { ...seeded, id };
}
async function park(id: string, userId: string) {
  await transitionApplication(db, { id, from: "AWAITING_HUMAN", to: "FAILED", actor: "WORKER", failureCode: "PREPARED", failureReason: "Prepared" });
  await savePrepared(db, {
    userId, applicationId: id, attempt: 0, reason: "LOGIN_REQUIRED", needs: [], gateReasons: [], notes: [], humanTouched: false, autoEligible: false,
    tailoredResumeId: null, answers: [], checkpoint: false,
  } as never, null);
}

describe("the account prompt", () => {
  it("comes from the handoff's own host, for its owner only", async () => {
    const a = await waiting("careers.acme.com");
    const other = await seedApplication(db, {});
    expect(await getSiteAccountPrompt(db, a.user.id, a.id)).toMatchObject({ host: "careers.acme.com", system: "generic", account: null });
    expect(await getSiteAccountPrompt(db, other.user.id, a.id)).toBeNull();
  });

  it.each([
    [null, "generic"], ["www.amazon.jobs", "generic"], ["careers.acme.com", "icims"], ["login.icims.com", "icims"], ["careers.acme.com", "workday"],
  ])("offers nothing for %s as %s", async (host, system) => {
    const a = await waiting(host, system);
    expect(await getSiteAccountPrompt(db, a.user.id, a.id)).toBeNull();
    expect(await listAccountApprovals(db, a.user.id)).toEqual([]);
  });

  it("is gone once a later handoff is an ordinary one", async () => {
    const a = await waiting("careers.acme.com");
    await transitionApplication(db, { id: a.id, from: "AWAITING_HUMAN", to: "RUNNING", actor: "USER" });
    await transitionApplication(db, { id: a.id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "LOGIN_REQUIRED", message: "Sign in yourself." });
    expect(await getSiteAccountPrompt(db, a.user.id, a.id)).toBeNull();
    await park(a.id, a.user.id);
    expect(await getPreparedSiteAccountPrompt(db, a.user.id, a.id)).toBeNull();
  });
});

describe("the tap", () => {
  it("signals the waiting run with the host from the database", async () => {
    const a = await waiting("careers.acme.com");
    const redis = redisStub();
    expect(await approveSiteChoice(db, redis as never, { userId: a.user.id, applicationId: a.id, choice: "CREATE_ACCOUNT", keyring })).toEqual({ ok: true });
    expect(JSON.stringify(redis.xadd.mock.calls)).toContain("careers.acme.com");
  });

  it("refuses someone else's, no vault key, and a saved choice with no account", async () => {
    const a = await waiting("careers.acme.com");
    const other = await seedApplication(db, {});
    const redis = redisStub();
    const input = { userId: a.user.id, applicationId: a.id, choice: "CREATE_ACCOUNT" as const, keyring };
    for (const over of [{ userId: other.user.id }, { keyring: null }, { choice: "USE_SAVED_ACCOUNT" as const }]) {
      expect((await approveSiteChoice(db, redis as never, { ...input, ...over })).ok).toBe(false);
    }
    expect(redis.xadd).not.toHaveBeenCalled();
  });

  it("in bulk starts one job per site, only the ticked ones, and ignores what is not on the user's list", async () => {
    const a = await waiting("careers.acme.com");
    const b = await waiting("careers.acme.com", "generic", a.user.id);
    const c = await waiting("careers-zed.icims.com", "icims", a.user.id);
    const d = await waiting("careers.other.com", "generic", a.user.id);
    const stranger = await waiting("careers.stranger.com");
    await park(b.id, a.user.id);
    const items = await listAccountApprovals(db, a.user.id);
    expect(items.map((i) => i.applicationId).sort()).toEqual([a.id, b.id, c.id, d.id].sort());
    const redis = redisStub();
    const out = await approveAccounts(db, redis as never, { userId: a.user.id, applicationIds: [a.id, b.id, c.id, stranger.id], keyring });
    expect(out).toMatchObject({ approved: 2, waitingOnSite: 1, failed: 0 });
    const sent = JSON.stringify(redis.xadd.mock.calls);
    expect(sent).toContain("careers-zed.icims.com");
    expect(sent).not.toContain("careers.other.com");
    expect(sent).not.toContain("stranger");
    // The waiting run is chosen over the parked one.
    expect((await db.select().from(applications).where(eq(applications.id, b.id)))[0]!.status).toBe("FAILED");
  });
});

describe("the vault", () => {
  it("keeps one password per user and host, encrypted, sized to the box", async () => {
    const { user } = await seedApplication(db, {});
    const vault = createSiteVault(db, user.id, { company: "Acme", profileEmail: "me@example.com" }, keyring);
    const made = (await vault.create("careers.acme.com", "generic", 14))!;
    expect(made.password).toHaveLength(14);
    expect(await vault.create("careers.acme.com", "generic", 0)).toBeNull();
    await expect(vault.create("www.amazon.jobs", "generic", 0)).rejects.toThrow();
    const [row] = await db.select().from(workdayAccounts).where(eq(workdayAccounts.userId, user.id));
    expect(row).toMatchObject({ system: "generic", tenantHost: "careers.acme.com", status: "PENDING_VERIFICATION" });
    expect(JSON.stringify(row)).not.toContain(made.password);
    expect(await readWorkdayPassword(db, user.id, row!.id, keyring)).toBe(made.password);
    expect(await vault.credentials("careers.acme.com")).toEqual(made);
  });
});
