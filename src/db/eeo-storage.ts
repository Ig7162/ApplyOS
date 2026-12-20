import {
  decryptEeo,
  EeoDecryptionError,
  EeoKeyNotFoundError,
  encryptEeo,
  isEeoEnvelope,
  isSensitiveEeo,
  type EeoKeyring,
} from "@/lib/eeo-crypto";
import { eeoDefaultsSchema, type EeoDefaults, type EeoEnvelope } from "@/db/types";

/** Thrown when EEO answers must be encrypted or decrypted but EEO_ENCRYPTION_KEY is not configured. */
export class EeoKeyMissingError extends Error {
  constructor() {
    super("EEO_ENCRYPTION_KEY is not set");
    this.name = "EeoKeyMissingError";
  }
}

/** The stored value is neither a valid envelope nor valid legacy plaintext. */
export class EeoMalformedError extends Error {
  constructor() {
    super("Stored EEO answers are not in a recognized format");
    this.name = "EeoMalformedError";
  }
}

/**
 * Reads what is stored in `candidate_profiles.eeo_defaults`: an envelope (decrypted) or a legacy plaintext object
 * from before encryption existed. Anything else, including an envelope that does not validate, throws rather than
 * quietly turning into all-DECLINE.
 */
export function readStoredEeo(raw: unknown, profileId: string, keyring: EeoKeyring | null): EeoDefaults {
  if (isEeoEnvelope(raw)) {
    if (!keyring) throw new EeoKeyMissingError();
    return decryptEeo(raw, profileId, keyring);
  }
  if (typeof raw === "object" && raw !== null && "ct" in raw) throw new EeoMalformedError();
  const legacy = eeoDefaultsSchema.safeParse(raw);
  if (!legacy.success) throw new EeoMalformedError();
  return legacy.data;
}

export type EeoUnreadableReason = "KEY_NOT_FOUND" | "DECRYPTION_FAILED" | "MALFORMED";

export type EeoReadResult = { ok: true; eeo: EeoDefaults } | { ok: false; reason: EeoUnreadableReason };

/**
 * Like readStoredEeo, but answers "unreadable" (and why) instead of throwing, so one bad row cannot lock a user out.
 * A missing key is a configuration problem, not a bad row, so EeoKeyMissingError still propagates.
 */
export function tryReadStoredEeo(raw: unknown, profileId: string, keyring: EeoKeyring | null): EeoReadResult {
  try {
    return { ok: true, eeo: readStoredEeo(raw, profileId, keyring) };
  } catch (err) {
    if (err instanceof EeoKeyNotFoundError) return { ok: false, reason: "KEY_NOT_FOUND" };
    if (err instanceof EeoDecryptionError) return { ok: false, reason: "DECRYPTION_FAILED" };
    if (err instanceof EeoMalformedError) return { ok: false, reason: "MALFORMED" };
    throw err;
  }
}

/**
 * What to store. All-DECLINE answers with no consent hold nothing sensitive, so they stay plain and need no key.
 * Anything else is encrypted, and without a key this refuses instead of falling back to plaintext.
 */
export function prepareStoredEeo(eeo: EeoDefaults, profileId: string, keyring: EeoKeyring | null): EeoDefaults | EeoEnvelope {
  if (!isSensitiveEeo(eeo)) return eeo;
  if (!keyring) throw new EeoKeyMissingError();
  return encryptEeo(eeo, profileId, keyring);
}
