import { tryReadStoredEeo } from "@/db/eeo-storage";
import { loadEeoKeyring, type EeoKeyring } from "@/lib/eeo-crypto";
import type { EeoAnswers } from "@/domain/eeo-mapping";

/**
 * Decrypts the profile's saved EEO answers in-process, at fill time only. Returns the answers only when the user
 * consented AND they could be read; otherwise null (EEO fields stay blank). `unavailable` is true when something went
 * wrong (missing/wrong key, malformed row) so the caller can log a bare `eeo_unavailable`: no detail, because error
 * messages and stored values must never reach a log.
 */
export function eeoForFill(
  raw: unknown,
  profileId: string,
  loadKeyring: () => EeoKeyring | null = loadEeoKeyring,
): { eeo: EeoAnswers | null; unavailable: boolean } {
  try {
    const read = tryReadStoredEeo(raw, profileId, loadKeyring());
    if (!read.ok) return { eeo: null, unavailable: true };
    const { consentedAt, ...answers } = read.eeo;
    return consentedAt === null ? { eeo: null, unavailable: false } : { eeo: answers, unavailable: false };
  } catch {
    // EeoKeyMissingError, a malformed key, anything else: treated as "not consented". Nothing is recorded about why.
    return { eeo: null, unavailable: true };
  }
}
