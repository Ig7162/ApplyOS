import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { VaultKeyMissingError, vaultEnvelopeSchema, type VaultEnvelope, type VaultKeyring } from "./workday-crypto";

/**
 * The Gmail app password, under the vault key ring (VAULT_ENCRYPTION_KEY) with its own AAD, so a Workday envelope can
 * never be read as one of these or the other way round. Errors never carry a key or a password.
 */
const aad = (userId: string): Buffer => Buffer.from(`applyos:mail-app-password:v1:${userId}`, "utf8");

export function encryptMailPassword(password: string, userId: string, keyring: VaultKeyring | null): VaultEnvelope {
  if (!keyring) throw new VaultKeyMissingError();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyring.current.key, iv);
  cipher.setAAD(aad(userId));
  const ct = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return { v: 1, kid: keyring.current.id, iv: iv.toString("base64"), ct: ct.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

/** Null when no configured key can read it. */
export function decryptMailPassword(envelope: unknown, userId: string, keyring: VaultKeyring | null): string | null {
  const parsed = vaultEnvelopeSchema.safeParse(envelope);
  if (!parsed.success || !keyring) return null;
  const e = parsed.data;
  const key = [keyring.current, ...keyring.previous].find((k) => k.id === e.kid);
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(e.iv, "base64"));
    decipher.setAAD(aad(userId));
    decipher.setAuthTag(Buffer.from(e.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(e.ct, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
