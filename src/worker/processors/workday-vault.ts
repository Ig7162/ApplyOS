import type { Db } from "@/db/application-transitions";
import {
  createWorkdayAccount, getWorkdayAccount, getWorkdayAutoCreate, getWorkdayAliasEmail, readWorkdayPassword, setWorkdayAccountStatus,
} from "@/db/workday-accounts";
import { generateWorkdayPassword, type VaultKeyring } from "@/lib/workday-crypto";
import type { PendingWorkdayChoice } from "@/domain/workday-account";
import type { WorkdayVault } from "../automation/types";

/** The worker's view of one user's vault, for one run. */
export function createWorkdayVault(
  db: Db,
  userId: string,
  run: { company: string; profileEmail: string; takeChoice?: (tenantHost: string) => Promise<PendingWorkdayChoice | null> },
  keyring: VaultKeyring,
): WorkdayVault {
  return {
    company: run.company,
    ...(run.takeChoice ? { takeChoice: run.takeChoice } : {}),
    autoCreate: async () => (await getWorkdayAutoCreate(db, userId)).enabled,
    find: (tenantHost) => getWorkdayAccount(db, userId, tenantHost),
    credentials: async (tenantHost) => {
      const account = await getWorkdayAccount(db, userId, tenantHost);
      if (!account) return null;
      const password = await readWorkdayPassword(db, userId, account.id, keyring);
      return password === null ? null : { email: account.email, password };
    },
    create: async (tenantHost) => {
      const email = (await getWorkdayAliasEmail(db, userId)) ?? run.profileEmail;
      const password = generateWorkdayPassword();
      const created = await createWorkdayAccount(db, userId, { tenantHost, company: run.company, email, password }, keyring);
      return created ? { email, password } : null;
    },
    setStatus: (tenantHost, status) => setWorkdayAccountStatus(db, userId, tenantHost, status),
  };
}
