import { eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { prepareStoredEeo, tryReadStoredEeo, type EeoUnreadableReason } from "@/db/eeo-storage";
import { candidateProfiles } from "@/db/schema";
import { isEeoEnvelope, isSensitiveEeo, type EeoKeyring } from "@/lib/eeo-crypto";

export interface ReencryptReport {
  scanned: number;
  /** Legacy plaintext rows that now hold ciphertext. */
  encrypted: number;
  /** Rows moved from an older key to the current one. */
  rotated: number;
  unchanged: number;
  failed: number;
  /** Why rows failed. Counts only, never contents. */
  failures: Record<EeoUnreadableReason | "OTHER", number>;
}

/**
 * Encrypts legacy plaintext EEO answers and moves rows from previous keys to the current one. Safe to run repeatedly.
 * Each row is locked while it is processed, so it cannot race a profile save. Reports counts only: never row contents.
 */
export async function reencryptAllEeo(db: Db, keyring: EeoKeyring, options: { dryRun?: boolean } = {}): Promise<ReencryptReport> {
  const report: ReencryptReport = {
    scanned: 0,
    encrypted: 0,
    rotated: 0,
    unchanged: 0,
    failed: 0,
    failures: { KEY_NOT_FOUND: 0, DECRYPTION_FAILED: 0, MALFORMED: 0, OTHER: 0 },
  };
  const ids = await db.select({ id: candidateProfiles.id }).from(candidateProfiles);

  for (const { id } of ids) {
    report.scanned += 1;
    try {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ eeoDefaults: candidateProfiles.eeoDefaults })
          .from(candidateProfiles)
          .where(eq(candidateProfiles.id, id))
          .for("update");
        if (!row) return;

        const raw = row.eeoDefaults;
        const wasEnvelope = isEeoEnvelope(raw);
        if (wasEnvelope && raw.kid === keyring.current.id) {
          report.unchanged += 1;
          return;
        }
        const read = tryReadStoredEeo(raw, id, keyring);
        if (!read.ok) {
          report.failed += 1;
          report.failures[read.reason] += 1;
          return;
        }
        const eeo = read.eeo;
        if (!wasEnvelope && !isSensitiveEeo(eeo)) {
          report.unchanged += 1;
          return;
        }
        if (!options.dryRun) {
          await tx.update(candidateProfiles).set({ eeoDefaults: prepareStoredEeo(eeo, id, keyring) }).where(eq(candidateProfiles.id, id));
        }
        if (wasEnvelope) report.rotated += 1;
        else report.encrypted += 1;
      });
    } catch {
      report.failed += 1; // no details on purpose: the error could mention the data
      report.failures.OTHER += 1;
    }
  }
  return report;
}
