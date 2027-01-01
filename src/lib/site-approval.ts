/**
 * The user's tap for an account on a job site: the single card, and "Create and sign in" for the ticked jobs on /review
 * (Workday's employers included, through their own path). The host always comes from the database.
 */
import type { Redis } from "ioredis";
import type { Db } from "@/db/application-transitions";
import { listPrepared, resumePrepared } from "@/db/prepared";
import { getReviewQueue } from "@/db/review-queue";
import { getPreparedSiteAccountPrompt, getSiteAccountPrompt, type SiteAccountPrompt } from "@/db/site-accounts";
import type { WorkdayChoice } from "@/domain/workday-account";
import { sendRunSignal } from "@/queue/enqueue";
import { approveWorkdayChoice, listWorkdayApprovals, type WorkdayApproval } from "./workday-approval";
import type { VaultKeyring } from "./workday-crypto";
import { clearPendingChoice, savePendingChoice } from "./workday-pending-choice";

const UNAVAILABLE = "That action isn't available in the current state.";
const NO_KEY = "VAULT_ENCRYPTION_KEY is not set on the server, so ApplyOS can't keep a password.";

function refusal(prompt: SiteAccountPrompt, choice: WorkdayChoice, keyring: VaultKeyring | null): string | null {
  if (!keyring) return NO_KEY;
  if (choice === "CREATE_ACCOUNT" && prompt.account) return "ApplyOS already has an account saved for this site.";
  if (choice === "USE_SAVED_ACCOUNT" && !prompt.account) return "There is no saved account for this site.";
  return null;
}

export async function approveSiteChoice(
  db: Db,
  redis: Redis,
  input: { userId: string; applicationId: string; choice: WorkdayChoice; keyring: VaultKeyring | null },
): Promise<WorkdayApproval> {
  const { userId, applicationId, choice, keyring } = input;
  const waiting = await getSiteAccountPrompt(db, userId, applicationId);
  const prompt = waiting ?? (await getPreparedSiteAccountPrompt(db, userId, applicationId));
  if (!prompt) return { ok: false, error: UNAVAILABLE };
  const error = refusal(prompt, choice, keyring);
  if (error) return { ok: false, error };
  if (waiting) {
    await sendRunSignal(redis, applicationId, {
      kind: choice, tenantHost: prompt.host, attempt: prompt.attempt, actor: "USER", userId, at: new Date().toISOString(),
    });
    return { ok: true };
  }
  // Stored before the application moves: without Redis nothing is reopened and the tap says so.
  try {
    await savePendingChoice(redis, userId, applicationId, prompt.host, choice);
  } catch {
    return { ok: false, error: "Couldn't save your choice. Try again." };
  }
  const app = await resumePrepared(db, userId, applicationId);
  if (!app) return { ok: false, error: UNAVAILABLE };
  return { ok: true, reopened: { id: app.id, attempt: app.attemptCount } };
}

/** "I'll sign in myself" on a prepared application: reopened with no account choice. */
export async function reopenSiteForOwnSignIn(db: Db, redis: Redis, input: { userId: string; applicationId: string }): Promise<WorkdayApproval> {
  const { userId, applicationId } = input;
  const prompt = await getPreparedSiteAccountPrompt(db, userId, applicationId);
  if (!prompt) return { ok: false, error: UNAVAILABLE };
  // An earlier tap's answer must not act now.
  await clearPendingChoice(redis, userId, applicationId, prompt.host).catch(() => {});
  const app = await resumePrepared(db, userId, applicationId);
  if (!app) return { ok: false, error: UNAVAILABLE };
  return { ok: true, reopened: { id: app.id, attempt: app.attemptCount } };
}

export interface AccountApprovalItem {
  applicationId: string;
  company: string;
  role: string;
  host: string;
  workday: boolean;
}

/**
 * Jobs stopped where ApplyOS may make an account, waiting runs first. Sites it can't make one on are not here, nor are
 * those an account is already saved for.
 */
export async function listAccountApprovals(db: Db, userId: string): Promise<AccountApprovalItem[]> {
  const out: AccountApprovalItem[] = [];
  const waiting = (await getReviewQueue(db, userId)).awaiting;
  const parked = (await listPrepared(db, userId)).filter((p) => !p.postingClosed && !p.archived && !p.sent);
  for (const a of waiting.filter((x) => x.reason === "LOGIN_REQUIRED")) {
    const p = await getSiteAccountPrompt(db, userId, a.id);
    if (p && !p.account) out.push({ applicationId: a.id, company: p.company, role: p.role, host: p.host, workday: false });
  }
  for (const item of parked.filter((x) => x.reason === "LOGIN_REQUIRED")) {
    const p = await getPreparedSiteAccountPrompt(db, userId, item.id);
    if (p && !p.account) out.push({ applicationId: item.id, company: p.company, role: p.role, host: p.host, workday: false });
  }
  for (const w of await listWorkdayApprovals(db, userId)) {
    const role = [...waiting, ...parked].find((a) => a.id === w.applicationId)?.role ?? "";
    out.push({ applicationId: w.applicationId, company: w.company, role: w.jobs > 1 ? `${role} and ${w.jobs - 1} more` : role, host: w.tenantHost, workday: true });
  }
  return out;
}

export interface ApprovedAccounts {
  approved: number;
  /** Ticked jobs on a site another ticked job goes first on. */
  waitingOnSite: number;
  failed: number;
  reopened: Array<{ id: string; attempt: number }>;
}

/** One job per site goes: one account, one emailed code at a time. */
export async function approveAccounts(
  db: Db,
  redis: Redis,
  input: { userId: string; applicationIds: readonly string[]; keyring: VaultKeyring | null },
): Promise<ApprovedAccounts> {
  const { userId, keyring } = input;
  const ticked = new Set(input.applicationIds);
  const out: ApprovedAccounts = { approved: 0, waitingOnSite: 0, failed: 0, reopened: [] };
  const hosts = new Set<string>();
  for (const item of await listAccountApprovals(db, userId)) {
    if (!ticked.has(item.applicationId)) continue;
    if (hosts.has(item.host)) {
      out.waitingOnSite += 1;
      continue;
    }
    hosts.add(item.host);
    const approve = item.workday ? approveWorkdayChoice : approveSiteChoice;
    const res = await approve(db, redis, { userId, applicationId: item.applicationId, choice: "CREATE_ACCOUNT", keyring });
    if (res.ok) out.approved += 1;
    else out.failed += 1;
    if (res.reopened) out.reopened.push(res.reopened);
  }
  return out;
}
