/**
 * "Sign in to all": one confirmed tap for every employer an account is already saved for. One run per employer goes
 * first; the others there follow only once that account has signed in since the tap (followSignIns, swept by the
 * worker). Each goes through the single card's path (approveWorkdayChoice), and every reopened one takes a daily run
 * slot. Nothing here submits, and NEEDS_USER accounts are never started.
 */
import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Db } from "@/db/application-transitions";
import { listPrepared } from "@/db/prepared";
import { getReviewQueue } from "@/db/review-queue";
import { withRunSlot } from "@/db/run-quota";
import { applications, workdayAccounts } from "@/db/schema";
import { listWorkdayAccounts, tenantsOf } from "@/db/workday-accounts";
import type { WorkdayAccountStatus } from "@/domain/workday-account";
import type { VaultKeyring } from "./workday-crypto";
import { approveWorkdayChoice } from "./workday-approval";

/** How long the others wait for the first sign-in. */
export const FOLLOW_FOR_MS = 14 * 24 * 60 * 60_000;

export interface SignInJob {
  applicationId: string;
  company: string;
  role: string;
  /** "waiting": its browser is open. */
  mode: "waiting" | "parked";
  /** Stopped on the account card, so the saved-account tap can move it. */
  canUse: boolean;
}

export interface SavedSignInEmployer {
  tenantHost: string;
  company: string;
  status: WorkdayAccountStatus;
  jobs: SignInJob[];
  /** A run there is queued or going for an earlier tap; the rest follow it. */
  going: boolean;
  canStart: boolean;
}

/** Employers with a saved account that applications are stopped at. Waiting runs come first, then the oldest saved. */
export async function listSavedSignIns(db: Db, userId: string): Promise<SavedSignInEmployer[]> {
  const accounts = await listWorkdayAccounts(db, userId);
  if (accounts.length === 0) return [];
  const byHost = new Map(accounts.map((a) => [a.tenantHost, a]));
  const walled = (reason: string | null) => reason === "WORKDAY_ACCOUNT" || reason === "LOGIN_REQUIRED";
  const waiting = (await getReviewQueue(db, userId)).awaiting.filter((a) => walled(a.reason));
  const parked = (await listPrepared(db, userId)).filter((p) => walled(p.reason) && !p.postingClosed && !p.archived && !p.sent);
  const stopped = [
    ...waiting.map((a) => ({ row: a, mode: "waiting" as const })),
    ...parked.map((p) => ({ row: p, mode: "parked" as const })),
  ];
  const apps = await db
    .select({ id: applications.id, jobUrl: applications.jobUrl, status: applications.status })
    .from(applications)
    .where(and(eq(applications.userId, userId), or(inArray(applications.status, ["QUEUED", "RUNNING"]), inArray(applications.id, stopped.map(({ row }) => row.id)))));
  const tenants = await tenantsOf(db, userId, apps);
  const movingAt = new Set(apps.filter((a) => a.status === "QUEUED" || a.status === "RUNNING").map((a) => tenants.get(a.id)));
  const followed = new Set(
    (await db.select({ host: workdayAccounts.tenantHost }).from(workdayAccounts).where(and(eq(workdayAccounts.userId, userId), isNotNull(workdayAccounts.followRequestedAt))))
      .map((r) => r.host),
  );

  const employers = new Map<string, SavedSignInEmployer>();
  for (const { row, mode } of stopped) {
    const account = byHost.get(tenants.get(row.id) ?? "");
    if (!account) continue;
    const employer = employers.get(account.tenantHost) ?? {
      tenantHost: account.tenantHost, company: account.company, status: account.status, jobs: [],
      going: followed.has(account.tenantHost) && movingAt.has(account.tenantHost), canStart: false,
    };
    employers.set(account.tenantHost, employer);
    employer.jobs.push({ applicationId: row.id, company: row.company, role: row.role, mode, canUse: row.reason === "WORKDAY_ACCOUNT" });
  }
  for (const e of employers.values()) e.canStart = e.status !== "NEEDS_USER" && !e.going && e.jobs.some((j) => j.canUse);
  return [...employers.values()].sort((a, b) => a.company.localeCompare(b.company));
}

export interface Reopened {
  id: string;
  attempt: number;
}

type Started = "started" | "capped" | "failed";

/** The single card's path. A waiting run is already counted; a saved one takes a daily slot. */
async function start(db: Db, redis: Redis, userId: string, job: SignInJob, keyring: VaultKeyring, now: Date, reopened: Reopened[]): Promise<Started> {
  const choose = () => approveWorkdayChoice(db, redis, { userId, applicationId: job.applicationId, choice: "USE_SAVED_ACCOUNT", keyring });
  if (job.mode === "waiting") return (await choose()).ok ? "started" : "failed";
  const slot = await withRunSlot(db, userId, now, choose, (r) => r.reopened !== undefined);
  if (!slot.allowed) return "capped";
  if (!slot.value.ok) return "failed";
  if (slot.value.reopened) reopened.push(slot.value.reopened);
  return "started";
}

const follow = (db: Db, userId: string, tenantHost: string, at: Date | null) =>
  db.update(workdayAccounts).set({ followRequestedAt: at }).where(and(eq(workdayAccounts.userId, userId), eq(workdayAccounts.tenantHost, tenantHost)));

export interface SignInToAll {
  started: number;
  /** Waiting for the first one at their employer to sign in. */
  following: number;
  capped: number;
  failed: number;
  /** Companies left alone: the saved account needs the user. */
  needsUser: string[];
  /** The caller enqueues these runs. */
  reopened: Reopened[];
}

export async function signInToAll(db: Db, redis: Redis, input: { userId: string; keyring: VaultKeyring | null; now?: Date }): Promise<SignInToAll> {
  const { userId, keyring } = input;
  const now = input.now ?? new Date();
  const out: SignInToAll = { started: 0, following: 0, capped: 0, failed: 0, needsUser: [], reopened: [] };
  const employers = await listSavedSignIns(db, userId);
  out.needsUser = employers.filter((e) => e.status === "NEEDS_USER").map((e) => e.company);
  if (!keyring) return out;
  for (const employer of employers) {
    if (!employer.canStart) continue;
    const [first, ...rest] = employer.jobs.filter((j) => j.canUse);
    // Noted first, so a sign-in that happens at once still counts.
    await follow(db, userId, employer.tenantHost, rest.length > 0 ? now : null);
    const result = await start(db, redis, userId, first!, keyring, now, out.reopened);
    if (result !== "started") {
      await follow(db, userId, employer.tenantHost, null);
      out[result] += 1;
      continue;
    }
    out.started += 1;
    out.following += rest.length;
  }
  return out;
}

/** The others at an employer whose account has signed in since the tap. */
export async function followSignIns(db: Db, redis: Redis, input: { keyring: VaultKeyring | null; now?: Date }): Promise<{ reopened: Reopened[] }> {
  const { keyring } = input;
  const now = input.now ?? new Date();
  const reopened: Reopened[] = [];
  if (!keyring) return { reopened };
  const asked = await db
    .select({
      userId: workdayAccounts.userId, tenantHost: workdayAccounts.tenantHost, status: workdayAccounts.status,
      at: workdayAccounts.followRequestedAt, signedIn: workdayAccounts.lastSignInAt,
    })
    .from(workdayAccounts)
    .where(isNotNull(workdayAccounts.followRequestedAt));
  for (const a of asked) {
    const at = a.at!;
    if (a.status === "NEEDS_USER" || now.getTime() - at.getTime() > FOLLOW_FOR_MS) {
      await follow(db, a.userId, a.tenantHost, null);
      continue;
    }
    if (a.status !== "ACTIVE" || !a.signedIn || a.signedIn < at) continue;
    const employer = (await listSavedSignIns(db, a.userId)).find((e) => e.tenantHost === a.tenantHost);
    // Cleared before anything starts: a second sweep finds nothing.
    await follow(db, a.userId, a.tenantHost, null);
    for (const job of employer?.jobs.filter((j) => j.canUse) ?? []) {
      if ((await start(db, redis, a.userId, job, keyring, now, reopened)) === "capped") {
        await follow(db, a.userId, a.tenantHost, at);
        break;
      }
    }
  }
  return { reopened };
}
