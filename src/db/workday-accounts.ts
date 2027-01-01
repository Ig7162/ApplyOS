import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/application-transitions";
import { applicationEvents, applications, preparedApplications, userSettings, workdayAccounts } from "@/db/schema";
import type { HumanReason } from "@/domain/application-transition";
import { isWorkdayFinishDetail, isWorkdayTenantHost, workdayTenantHost, type WorkdayAccountStatus } from "@/domain/workday-account";
import { decryptPassword, encryptPassword, type VaultKeyring } from "@/lib/workday-crypto";

/** The Workday account vault. Every function is scoped by `userId`. Never log an email or anything about a password. */

/** What a list or card may hold: no ciphertext. */
export interface WorkdayAccountRow {
  id: string;
  tenantHost: string;
  company: string;
  email: string;
  status: WorkdayAccountStatus;
  createdAt: Date;
  passwordSeen: boolean;
}

const publicColumns = {
  id: workdayAccounts.id,
  tenantHost: workdayAccounts.tenantHost,
  company: workdayAccounts.company,
  email: workdayAccounts.email,
  status: workdayAccounts.status,
  createdAt: workdayAccounts.createdAt,
  passwordSeenAt: workdayAccounts.passwordSeenAt,
};
const toRow = ({ passwordSeenAt, ...r }: Omit<WorkdayAccountRow, "passwordSeen"> & { passwordSeenAt: Date | null }): WorkdayAccountRow => ({
  ...r,
  passwordSeen: passwordSeenAt !== null,
});

const mine = (userId: string, tenantHost: string) => and(eq(workdayAccounts.userId, userId), eq(workdayAccounts.tenantHost, tenantHost));

export async function listWorkdayAccounts(db: Db, userId: string): Promise<WorkdayAccountRow[]> {
  const rows = await db.select(publicColumns).from(workdayAccounts).where(eq(workdayAccounts.userId, userId)).orderBy(desc(workdayAccounts.createdAt));
  return rows.map(toRow);
}

export async function getWorkdayAccount(db: Db, userId: string, tenantHost: string): Promise<WorkdayAccountRow | null> {
  const [row] = await db.select(publicColumns).from(workdayAccounts).where(mine(userId, tenantHost));
  return row ? toRow(row) : null;
}

/** False when this user already has an account row for the tenant. */
export async function createWorkdayAccount(
  db: Db,
  userId: string,
  input: { tenantHost: string; company: string; email: string; password: string },
  keyring: VaultKeyring,
): Promise<boolean> {
  if (!isWorkdayTenantHost(input.tenantHost)) throw new Error("Not a Workday tenant host");
  const rows = await db
    .insert(workdayAccounts)
    .values({
      userId,
      tenantHost: input.tenantHost,
      company: input.company,
      email: z.email().parse(input.email),
      password: encryptPassword(input.password, { userId, tenantHost: input.tenantHost }, keyring),
    })
    .onConflictDoNothing()
    .returning({ id: workdayAccounts.id });
  return rows.length > 0;
}

export async function setWorkdayAccountStatus(db: Db, userId: string, tenantHost: string, status: WorkdayAccountStatus, now = new Date()): Promise<void> {
  await db
    .update(workdayAccounts)
    .set({ status, statusChangedAt: now, updatedAt: now, ...(status === "ACTIVE" ? { lastSignInAt: now } : {}) })
    .where(mine(userId, tenantHost));
}

/** Null when the row is not this user's or no configured key can read it. */
export async function readWorkdayPassword(db: Db, userId: string, accountId: string, keyring: VaultKeyring | null): Promise<string | null> {
  const [row] = await db
    .select({ tenantHost: workdayAccounts.tenantHost, envelope: workdayAccounts.password })
    .from(workdayAccounts)
    .where(and(eq(workdayAccounts.id, accountId), eq(workdayAccounts.userId, userId)));
  return row ? decryptPassword(row.envelope, { userId, tenantHost: row.tenantHost }, keyring) : null;
}

export async function markWorkdayPasswordSeen(db: Db, userId: string, accountId: string, now = new Date()): Promise<void> {
  await db
    .update(workdayAccounts)
    .set({ passwordSeenAt: now, updatedAt: now })
    .where(and(eq(workdayAccounts.id, accountId), eq(workdayAccounts.userId, userId), isNull(workdayAccounts.passwordSeenAt)));
}

/** Removes ApplyOS's copy only. The account at the employer stays. */
export async function deleteWorkdayAccount(db: Db, userId: string, accountId: string): Promise<boolean> {
  const rows = await db
    .delete(workdayAccounts)
    .where(and(eq(workdayAccounts.id, accountId), eq(workdayAccounts.userId, userId)))
    .returning({ id: workdayAccounts.id });
  return rows.length > 0;
}

export async function getWorkdayAliasEmail(db: Db, userId: string): Promise<string | null> {
  const [row] = await db.select({ email: userSettings.workdayAliasEmail }).from(userSettings).where(eq(userSettings.userId, userId));
  return row?.email ?? null;
}

/** Empty clears it. Throws a ZodError for anything that is not an email address. */
export async function setWorkdayAliasEmail(db: Db, userId: string, raw: unknown): Promise<void> {
  const value = z.string().trim().max(254).parse(raw ?? "");
  const workdayAliasEmail = value === "" ? null : z.email().parse(value);
  await db
    .insert(userSettings)
    .values({ userId, workdayAliasEmail })
    .onConflictDoUpdate({ target: userSettings.userId, set: { workdayAliasEmail, updatedAt: new Date() } });
}

/** "Create accounts without asking". Off until the user switches it on; `since` is the server's clock. */
export async function getWorkdayAutoCreate(db: Db, userId: string): Promise<{ enabled: boolean; since: Date | null }> {
  const [row] = await db
    .select({ enabled: userSettings.workdayAutoCreate, since: userSettings.workdayAutoCreateAt })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  return row?.enabled ? { enabled: true, since: row.since } : { enabled: false, since: null };
}

export async function setWorkdayAutoCreate(db: Db, userId: string, on: boolean, now = new Date()): Promise<void> {
  // Saving it again keeps the first date.
  const since = on ? sql`coalesce(${userSettings.workdayAutoCreateAt}, ${now.toISOString()}::timestamptz)` : null;
  await db
    .insert(userSettings)
    .values({ userId, workdayAutoCreate: on, workdayAutoCreateAt: on ? now : null })
    .onConflictDoUpdate({ target: userSettings.userId, set: { workdayAutoCreate: on, workdayAutoCreateAt: since, updatedAt: now } });
}

/** Re-encrypts rows still under a previous key. Counts only. */
export async function reencryptWorkdayAccounts(db: Db, keyring: VaultKeyring): Promise<{ rotated: number; current: number; unreadable: number }> {
  const out = { rotated: 0, current: 0, unreadable: 0 };
  const rows = await db.select({ id: workdayAccounts.id, userId: workdayAccounts.userId, tenantHost: workdayAccounts.tenantHost, envelope: workdayAccounts.password }).from(workdayAccounts);
  for (const r of rows) {
    if (r.envelope.kid === keyring.current.id) {
      out.current += 1;
      continue;
    }
    const password = decryptPassword(r.envelope, r, keyring);
    if (password === null) {
      out.unreadable += 1;
      continue;
    }
    await db.update(workdayAccounts).set({ password: encryptPassword(password, r, keyring), updatedAt: new Date() }).where(eq(workdayAccounts.id, r.id));
    out.rotated += 1;
  }
  return out;
}

export interface WorkdayPrompt {
  company: string;
  tenantHost: string;
  attempt: number;
  account: WorkdayAccountRow | null;
  /** New for every handoff, so a card starts fresh each time. */
  handoffId: string;
  /** The account form is waiting for the user's last step: what to do, to show prominently. */
  finish?: string;
  /** The application is parked as prepared: an answer reopens it. */
  prepared?: boolean;
}

/** What the card asks about: only for this user's run that is waiting on a WORKDAY_ACCOUNT handoff. */
export async function getWorkdayPrompt(db: Db, userId: string, applicationId: string): Promise<WorkdayPrompt | null> {
  const [app] = await db
    .select({ company: applications.company, attempt: applications.attemptCount })
    .from(applications)
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.userId, userId),
        eq(applications.status, "AWAITING_HUMAN"),
        eq(applications.humanActionReason, "WORKDAY_ACCOUNT"),
      ),
    );
  if (!app) return null;
  const [event] = await db
    .select({ id: applicationEvents.id, metadata: applicationEvents.metadata, message: applicationEvents.message })
    .from(applicationEvents)
    .where(and(
      eq(applicationEvents.applicationId, applicationId),
      eq(applicationEvents.toStatus, "AWAITING_HUMAN"),
      // The handoff itself, not a note written during the wait.
      or(isNull(applicationEvents.fromStatus), ne(applicationEvents.fromStatus, "AWAITING_HUMAN")),
    ))
    .orderBy(desc(applicationEvents.createdAt))
    .limit(1);
  const tenantHost = event?.metadata?.workdayTenant;
  if (!event || typeof tenantHost !== "string" || !isWorkdayTenantHost(tenantHost)) return null;
  return {
    company: app.company, tenantHost, attempt: app.attempt, account: await getWorkdayAccount(db, userId, tenantHost), handoffId: String(event.id),
    ...(isWorkdayFinishDetail(event.message) ? { finish: event.message } : {}),
  };
}

/**
 * The same card for a PREPARED application whose last handoff was the account wall. The tenant is read from the
 * event that carried it (the handoff, or the park that replaced it).
 */
export async function getPreparedWorkdayPrompt(db: Db, userId: string, applicationId: string): Promise<WorkdayPrompt | null> {
  const [app] = await db
    .select({ company: applications.company, attempt: applications.attemptCount })
    .from(applications)
    .innerJoin(preparedApplications, and(eq(preparedApplications.applicationId, applications.id), eq(preparedApplications.userId, userId)))
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.userId, userId),
        eq(applications.status, "FAILED"),
        eq(applications.failureCode, "PREPARED"),
        eq(preparedApplications.reason, "WORKDAY_ACCOUNT"),
      ),
    );
  if (!app) return null;
  const [event] = await db
    .select({ id: applicationEvents.id, metadata: applicationEvents.metadata })
    .from(applicationEvents)
    .where(and(eq(applicationEvents.applicationId, applicationId), sql`${applicationEvents.metadata}->>'workdayTenant' is not null`))
    .orderBy(desc(applicationEvents.createdAt))
    .limit(1);
  const tenantHost = event?.metadata?.workdayTenant;
  if (!event || typeof tenantHost !== "string" || !isWorkdayTenantHost(tenantHost)) return null;
  return {
    company: app.company, tenantHost, attempt: app.attempt, account: await getWorkdayAccount(db, userId, tenantHost), handoffId: String(event.id),
    prepared: true,
  };
}

/** The tenant each of the user's applications is at: the latest one a handoff named, else the job link's own. */
export async function tenantsOf(db: Db, userId: string, apps: readonly { id: string; jobUrl?: string | undefined }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (apps.length === 0) return out;
  const named = await db
    .select({ id: applicationEvents.applicationId, tenant: sql<string | null>`${applicationEvents.metadata}->>'workdayTenant'` })
    .from(applicationEvents)
    .innerJoin(applications, and(eq(applications.id, applicationEvents.applicationId), eq(applications.userId, userId)))
    .where(and(inArray(applicationEvents.applicationId, apps.map((a) => a.id)), sql`${applicationEvents.metadata}->>'workdayTenant' is not null`))
    .orderBy(desc(applicationEvents.createdAt));
  for (const e of named) if (!out.has(e.id) && e.tenant && isWorkdayTenantHost(e.tenant)) out.set(e.id, e.tenant);
  for (const a of apps) {
    const host = out.has(a.id) || !a.jobUrl ? null : workdayTenantHost(a.jobUrl);
    if (host) out.set(a.id, host);
  }
  return out;
}

/** For the words on lists and cards: which of these stops are at an employer an account is already saved for. */
export async function savedAccountsFor(
  db: Db,
  userId: string,
  apps: readonly { id: string; jobUrl?: string | undefined; reason: HumanReason | null }[],
): Promise<Map<string, WorkdayAccountStatus>> {
  const out = new Map<string, WorkdayAccountStatus>();
  const walled = apps.filter((a) => a.reason === "WORKDAY_ACCOUNT" || a.reason === "LOGIN_REQUIRED");
  if (walled.length === 0) return out;
  const accounts = new Map((await listWorkdayAccounts(db, userId)).map((a) => [a.tenantHost, a.status]));
  if (accounts.size === 0) return out;
  for (const [id, tenant] of await tenantsOf(db, userId, walled)) {
    const status = accounts.get(tenant);
    if (status) out.set(id, status);
  }
  return out;
}
