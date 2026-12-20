import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { eeoDefaultsSchema, eeoEnvelopeSchema, type EeoDefaults, type EeoEnvelope } from "@/db/types";

/** AES-256-GCM for EEO answers. Pure: no database, no environment except in loadEeoKeyring. */

export interface EeoKey {
  readonly id: string;
  readonly key: Buffer;
}

export interface EeoKeyring {
  /** Used for every new encryption. */
  readonly current: EeoKey;
  /** Still accepted for decryption, so a rotation does not lock anyone out. */
  readonly previous: readonly EeoKey[];
}

const IV_BYTES = 12;

/** Accepts 64 hex characters or base64 of 32 bytes (`openssl rand -hex 32` or `openssl rand -base64 32`). */
export function parseEeoKey(value: string): EeoKey {
  const trimmed = value.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(trimmed) ? Buffer.from(trimmed, "hex") : Buffer.from(trimmed, "base64");
  // Never include the value in the message: it is a secret.
  if (key.length !== 32) throw new Error("EEO encryption key must be 32 bytes (64 hex characters or base64)");
  return { id: createHash("sha256").update(key).digest("hex").slice(0, 8), key };
}

/** Null when no key is configured. Throws on a malformed key. EEO_ENCRYPTION_KEY_PREVIOUS may list several, comma separated. */
export function loadEeoKeyring(source: Record<string, string | undefined> = process.env): EeoKeyring | null {
  const current = source.EEO_ENCRYPTION_KEY?.trim();
  if (!current) return null;
  const previous = (source.EEO_ENCRYPTION_KEY_PREVIOUS ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v.length > 0)
    .map(parseEeoKey);
  return { current: parseEeoKey(current), previous };
}

export function isEeoEnvelope(value: unknown): value is EeoEnvelope {
  return eeoEnvelopeSchema.safeParse(value).success;
}

/** True when there is anything worth protecting: consent was given or any answer is not DECLINE. */
export function isSensitiveEeo(eeo: EeoDefaults): boolean {
  return (
    eeo.consentedAt !== null ||
    eeo.gender !== "DECLINE" ||
    eeo.raceEthnicity !== "DECLINE" ||
    eeo.hispanicLatino !== "DECLINE" ||
    eeo.veteranStatus !== "DECLINE" ||
    eeo.disabilityStatus !== "DECLINE"
  );
}

/** Binds a ciphertext to one profile row, so copying it to another row fails to decrypt. */
function aad(profileId: string): Buffer {
  return Buffer.from(`applyos:eeo:v1:${profileId}`, "utf8");
}

export function encryptEeo(eeo: EeoDefaults, profileId: string, keyring: EeoKeyring): EeoEnvelope {
  const iv = randomBytes(IV_BYTES); // a fresh IV for every encryption, never reused with the same key
  const cipher = createCipheriv("aes-256-gcm", keyring.current.key, iv);
  cipher.setAAD(aad(profileId));
  const ct = Buffer.concat([cipher.update(JSON.stringify(eeoDefaultsSchema.parse(eeo)), "utf8"), cipher.final()]);
  return {
    v: 1,
    kid: keyring.current.id,
    iv: iv.toString("base64"),
    ct: ct.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
}

/** No configured key matches the fingerprint stored with the ciphertext. */
export class EeoKeyNotFoundError extends Error {
  constructor() {
    super("No configured key matches this EEO ciphertext");
    this.name = "EeoKeyNotFoundError";
  }
}

/** The key matched but the data did not authenticate or parse: wrong profile, tampered, or corrupted. */
export class EeoDecryptionError extends Error {
  constructor() {
    super("EEO ciphertext could not be decrypted");
    this.name = "EeoDecryptionError";
  }
}

/** Throws EeoKeyNotFoundError, or EeoDecryptionError if the data was tampered with or belongs to a different profile. */
export function decryptEeo(envelope: EeoEnvelope, profileId: string, keyring: EeoKeyring): EeoDefaults {
  const key = [keyring.current, ...keyring.previous].find((k) => k.id === envelope.kid);
  if (!key) throw new EeoKeyNotFoundError();
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(envelope.iv, "base64"));
    decipher.setAAD(aad(profileId));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(envelope.ct, "base64")), decipher.final()]).toString("utf8");
    return eeoDefaultsSchema.parse(JSON.parse(plain));
  } catch {
    // Deliberately no inner message: parse errors can quote the data.
    throw new EeoDecryptionError();
  }
}
