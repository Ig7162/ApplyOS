/**
 * Re-encrypts Workday account passwords still on a previous key.
 *   pnpm db:encrypt-vault
 * Needs VAULT_ENCRYPTION_KEY (and VAULT_ENCRYPTION_KEY_PREVIOUS while rotating). Prints counts, never data.
 */
import { db } from "@/db";
import { reencryptWorkdayAccounts } from "@/db/workday-accounts";
import { loadVaultKeyring } from "@/lib/workday-crypto";

async function main() {
  const keyring = loadVaultKeyring();
  if (!keyring) {
    console.error("VAULT_ENCRYPTION_KEY is not set. Generate one with: openssl rand -hex 32");
    process.exit(1);
  }
  const report = await reencryptWorkdayAccounts(db, keyring);
  console.log("done:", JSON.stringify(report));
  if (report.unreadable > 0) console.error(`${report.unreadable} row(s) match no configured key: put the old one in VAULT_ENCRYPTION_KEY_PREVIOUS and run again.`);
  process.exit(report.unreadable > 0 ? 2 : 0);
}
main();
