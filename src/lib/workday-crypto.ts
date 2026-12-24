import { createCipheriv, createDecipheriv, randomBytes, randomInt } from "node:crypto";
import { z } from "zod";
import { parseEeoKey, type EeoKey, type EeoKeyring } from "./eeo-crypto";

/**
 * AES-256-GCM for Workday account passwords, with the vault's OWN key ring (VAULT_ENCRYPTION_KEY, and
 * VAULT_ENCRYPTION_KEY_PREVIOUS while rotating). Errors never carry a key or a password.
 */

export type VaultKeyring = EeoKeyring;

export const vaultEnvelopeSchema = z.object({ v: z.literal(1), kid: z.string(), iv: z.string(), ct: z.string(), tag: z.string() }).strict();
export type VaultEnvelope = z.infer<typeof vaultEnvelopeSchema>;

export class VaultKeyMissingError extends Error {
  constructor() {
    super("VAULT_ENCRYPTION_KEY is not set");
    this.name = "VaultKeyMissingError";
  }
}

function parseKey(value: string): EeoKey {
  try {
    return parseEeoKey(value);
  } catch {
    throw new Error("VAULT_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)");
  }
}

/** Null when no key is configured. Throws on a malformed key. */
export function loadVaultKeyring(source: Record<string, string | undefined> = process.env): VaultKeyring | null {
  const current = source.VAULT_ENCRYPTION_KEY?.trim();
  if (!current) return null;
  const previous = (source.VAULT_ENCRYPTION_KEY_PREVIOUS ?? "").split(",").map((v) => v.trim()).filter(Boolean).map(parseKey);
  return { current: parseKey(current), previous };
}

/** A malformed key reads as "no key", so nothing is created and pages still render. */
export function usableVaultKeyring(source: Record<string, string | undefined> = process.env): VaultKeyring | null {
  try {
    return loadVaultKeyring(source);
  } catch {
    return null;
  }
}

/** Binds a ciphertext to one user's account on one tenant. */
export interface VaultBinding {
  userId: string;
  tenantHost: string;
}
const aad = (b: VaultBinding): Buffer => Buffer.from(`applyos:workday:v1:${b.userId}:${b.tenantHost}`, "utf8");

export function encryptPassword(password: string, binding: VaultBinding, keyring: VaultKeyring | null): VaultEnvelope {
  if (!keyring) throw new VaultKeyMissingError();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyring.current.key, iv);
  cipher.setAAD(aad(binding));
  const ct = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return { v: 1, kid: keyring.current.id, iv: iv.toString("base64"), ct: ct.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

/** Null when no configured key can read it (missing, rotated away, tampered or moved to another row). */
export function decryptPassword(envelope: unknown, binding: VaultBinding, keyring: VaultKeyring | null): string | null {
  const parsed = vaultEnvelopeSchema.safeParse(envelope);
  if (!parsed.success || !keyring) return null;
  const e = parsed.data;
  const key = [keyring.current, ...keyring.previous].find((k) => k.id === e.kid);
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(e.iv, "base64"));
    decipher.setAAD(aad(binding));
    decipher.setAuthTag(Buffer.from(e.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(e.ct, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** No look-alikes (0 O 1 l I), so it can be typed from a screen. */
export const PASSWORD_SETS = {
  upper: "ABCDEFGHJKLMNPQRSTUVWXYZ",
  lower: "abcdefghijkmnopqrstuvwxyz",
  digit: "23456789",
  symbol: "!@#$%^&*-_=+?",
} as const;
export const PASSWORD_LENGTH = 20;

/** Crypto-random: at least one of each class, and never the same character twice in a row. */
export function generateWorkdayPassword(length = PASSWORD_LENGTH): string {
  if (length < 12 || length > 64) throw new Error("Password length must be 12 to 64");
  const sets = Object.values(PASSWORD_SETS);
  const all = sets.join("");
  const pick = (from: string) => from.charAt(randomInt(from.length));
  for (;;) {
    const chars = Array.from({ length }, () => pick(all));
    const password = chars.join("");
    if (sets.every((set) => chars.some((c) => set.includes(c))) && !/(.)\1/.test(password)) return password;
  }
}
