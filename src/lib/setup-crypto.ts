import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { setupPrivateSchema, type SetupPrivate } from "@/db/types";
import type { EeoKeyring } from "./eeo-crypto";

/** AES-256-GCM for the private /setup answers, with the EEO key ring. Errors never carry data. */

export const setupEnvelopeSchema = z.object({ v: z.literal(1), kid: z.string(), iv: z.string(), ct: z.string(), tag: z.string() });
export type SetupEnvelope = z.infer<typeof setupEnvelopeSchema>;

/** Binds a ciphertext to one user's row. */
const aad = (userId: string): Buffer => Buffer.from(`applyos:setup:v1:${userId}`, "utf8");

export function encryptSetup(value: SetupPrivate, userId: string, keyring: EeoKeyring): SetupEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyring.current.key, iv);
  cipher.setAAD(aad(userId));
  const ct = Buffer.concat([cipher.update(JSON.stringify(setupPrivateSchema.parse(value)), "utf8"), cipher.final()]);
  return { v: 1, kid: keyring.current.id, iv: iv.toString("base64"), ct: ct.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

/** Null when no configured key can read it. */
export function decryptSetup(envelope: SetupEnvelope, userId: string, keyring: EeoKeyring | null): SetupPrivate | null {
  const key = keyring ? [keyring.current, ...keyring.previous].find((k) => k.id === envelope.kid) : undefined;
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(envelope.iv, "base64"));
    decipher.setAAD(aad(userId));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(envelope.ct, "base64")), decipher.final()]).toString("utf8");
    const parsed = setupPrivateSchema.safeParse(JSON.parse(plain));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
