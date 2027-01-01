/**
 * Encrypts legacy plaintext EEO answers and re-encrypts rows still on a previous key.
 *   pnpm db:encrypt-eeo --dry-run    # report only
 *   pnpm db:encrypt-eeo              # do it
 * Needs EEO_ENCRYPTION_KEY (and EEO_ENCRYPTION_KEY_PREVIOUS while rotating). Prints counts, never data.
 */
import { db } from "@/db";
import { reencryptAllEeo } from "@/db/eeo-reencrypt";
import { reencryptSentRecords } from "@/db/sent-records";
import { reencryptSetupAnswers } from "@/db/setup-answers";
import { loadEeoKeyring } from "@/lib/eeo-crypto";

async function main() {
  const keyring = loadEeoKeyring();
  if (!keyring) {
    console.error("EEO_ENCRYPTION_KEY is not set. Generate one with: openssl rand -hex 32");
    process.exit(1);
  }
  const dryRun = process.argv.includes("--dry-run");
  const report = await reencryptAllEeo(db, keyring, { dryRun });
  console.log(dryRun ? "dry run (nothing written):" : "done:", JSON.stringify(report));
  const hints: Record<string, string> = {
    KEY_NOT_FOUND:
      "encrypted with a key that is not EEO_ENCRYPTION_KEY or EEO_ENCRYPTION_KEY_PREVIOUS. If .env has more than one EEO_ENCRYPTION_KEY line, or you generated a new key, put the old key in EEO_ENCRYPTION_KEY_PREVIOUS and run this again. If the old key is gone, re-save your EEO answers on the profile page.",
    DECRYPTION_FAILED: "the key matched but the data would not decrypt (copied to another profile, or damaged).",
    MALFORMED: "the stored value is not in a recognized format.",
    OTHER: "unexpected error while processing the row (for example the database was unreachable).",
  };
  for (const [reason, count] of Object.entries(report.failures)) {
    if (count > 0) console.error(`${count} row(s): ${hints[reason]}`);
  }
  const setup = await reencryptSetupAnswers(db, keyring, { dryRun });
  console.log("setup answers:", JSON.stringify(setup));
  const sent = await reencryptSentRecords(db, keyring, { dryRun });
  console.log("sent records:", JSON.stringify(sent));
  process.exit(report.failed + setup.failed + sent.failed > 0 ? 2 : 0);
}
main();
