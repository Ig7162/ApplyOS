/**
 * Accounts on job sites other than Workday, in the same vault table (`workday_accounts`, `system` set) under the same
 * key ring and rules: one password per user and exact host, committed before anything is typed. Every function is scoped
 * by `userId`. Never log an email, a host or anything about a password.
 */
import { and, desc, eq, isNull, ne, or } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/application-transitions";
import { applicationEvents, applications, preparedApplications, workdayAccounts } from "@/db/schema";
import { isSiteAccountHost, SITE_ACCOUNT_SYSTEMS, type SiteAccountSystem } from "@/domain/site-account";
import type { PendingWorkdayChoice } from "@/domain/workday-account";
import { encryptPassword, generateWorkdayPassword, PASSWORD_LENGTH, type VaultKeyring } from "@/lib/workday-crypto";
import type { SiteAccounts } from "@/worker/automation/types";
import { getWorkdayAccount, readWorkdayPassword, setWorkdayAccountStatus, type WorkdayAccountRow } from "./workday-accounts";

/** The worker's view of one user's accounts, for one run. */
export function createSiteVault(
  db: Db,
  userId: string,
  run: { company: string; profileEmail: string; takeChoice?: (host: string) => Promise<PendingWorkdayChoice | null> },
  keyring: VaultKeyring,
): SiteAccounts {
  return {
    company: run.company,
    email: run.profileEmail,
    ...(run.takeChoice ? { takeChoice: run.takeChoice } : {}),
    find: (host) => getWorkdayAccount(db, userId, host),
    credentials: async (host) => {
      const account = await getWorkdayAccount(db, userId, host);
      if (!account) return null;
      const password = await readWorkdayPassword(db, userId, account.id, keyring);
      return password === null ? null : { email: account.email, password };
    },
    create: async (host, system, maxLength) => {
      if (system === "oracle" || !isSiteAccountHost(system, host)) throw new Error("Not a site an account is made on");
      const email = z.email().parse(run.profileEmail);
      const password = generateWorkdayPassword(maxLength > 0 ? Math.min(maxLength, PASSWORD_LENGTH) : PASSWORD_LENGTH);
      const rows = await db
        .insert(workdayAccounts)
        .values({ userId, tenantHost: host, system, company: run.company, email, password: encryptPassword(password, { userId, tenantHost: host }, keyring) })
        .onConflictDoNothing()
        .returning({ id: workdayAccounts.id });
      return rows.length > 0 ? { email, password } : null;
    },
    setStatus: (host, status) => setWorkdayAccountStatus(db, userId, host, status),
  };
}

export interface SiteAccountPrompt {
  company: string;
  role: string;
  host: string;
  system: SiteAccountSystem;
  attempt: number;
  account: WorkdayAccountRow | null;
  /** New for every handoff, so a card starts fresh each time. */
  handoffId: string;
  /** The last step is the user's: what to do. */
  finish?: string;
  prepared?: boolean;
}

const metadataSchema = z.object({ accountHost: z.string().max(255), accountSystem: z.enum(SITE_ACCOUNT_SYSTEMS) });
const isFinish = (message: string | null): message is string => message?.startsWith("Almost done: ") === true;

/**
 * What the latest handoff offered, if it offered an account: a later ordinary handoff takes the offer away. The host is
 * read from the database and checked again.
 */
async function offered(db: Db, userId: string, applicationId: string) {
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
  const meta = metadataSchema.safeParse(event?.metadata);
  if (!event || !meta.success) return null;
  const { accountHost: host, accountSystem: system } = meta.data;
  if (!isSiteAccountHost(system, host)) return null;
  return {
    host, system, handoffId: String(event.id), message: event.message,
    account: system === "oracle" ? null : await getWorkdayAccount(db, userId, host),
  };
}

/** Only for this user's run that is waiting at a sign-in the run offered to handle. */
export async function getSiteAccountPrompt(db: Db, userId: string, applicationId: string): Promise<SiteAccountPrompt | null> {
  const [app] = await db
    .select({ company: applications.company, role: applications.role, attempt: applications.attemptCount })
    .from(applications)
    .where(and(
      eq(applications.id, applicationId),
      eq(applications.userId, userId),
      eq(applications.status, "AWAITING_HUMAN"),
      eq(applications.humanActionReason, "LOGIN_REQUIRED"),
    ));
  if (!app) return null;
  const found = await offered(db, userId, applicationId);
  if (!found) return null;
  const { message, ...rest } = found;
  return { ...app, ...rest, ...(isFinish(message) ? { finish: message } : {}) };
}

/** The same card for a PREPARED application whose last handoff offered it. */
export async function getPreparedSiteAccountPrompt(db: Db, userId: string, applicationId: string): Promise<SiteAccountPrompt | null> {
  const [app] = await db
    .select({ company: applications.company, role: applications.role, attempt: applications.attemptCount })
    .from(applications)
    .innerJoin(preparedApplications, and(eq(preparedApplications.applicationId, applications.id), eq(preparedApplications.userId, userId)))
    .where(and(
      eq(applications.id, applicationId),
      eq(applications.userId, userId),
      eq(applications.status, "FAILED"),
      eq(applications.failureCode, "PREPARED"),
      eq(preparedApplications.reason, "LOGIN_REQUIRED"),
    ));
  if (!app) return null;
  const found = await offered(db, userId, applicationId);
  if (!found) return null;
  const { host, system, handoffId, account } = found;
  return { ...app, host, system, handoffId, account, prepared: true };
}
