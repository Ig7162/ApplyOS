import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import type { EeoKeyring } from "./eeo-crypto";
import { reportEnvelopeSchema, type ReportEnvelope } from "./report-crypto";

/** AES-256-GCM for a one-time consent (label and exact wording), with the EEO key ring. Errors never carry data. */
export type ConsentEnvelope = ReportEnvelope;

const consentSchema = z.object({ label: z.string(), wording: z.string() });
export type ConsentText = z.infer<typeof consentSchema>;

const aad = (userId: string, applicationId: string): Buffer => Buffer.from(`applyos:consent:v1:${userId}:${applicationId}`, "utf8");

export function encryptConsent(text: ConsentText, userId: string, applicationId: string, keyring: EeoKeyring): ConsentEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyring.current.key, iv);
  cipher.setAAD(aad(userId, applicationId));
  const ct = Buffer.concat([cipher.update(JSON.stringify(consentSchema.parse(text)), "utf8"), cipher.final()]);
  return { v: 1, kid: keyring.current.id, iv: iv.toString("base64"), ct: ct.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

export function decryptConsent(stored: unknown, userId: string, applicationId: string, keyring: EeoKeyring | null): ConsentText | null {
  const envelope = reportEnvelopeSchema.safeParse(stored);
  if (!envelope.success || !keyring) return null;
  const { kid, iv, ct, tag } = envelope.data;
  const key = [keyring.current, ...keyring.previous].find((k) => k.id === kid);
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(iv, "base64"));
    decipher.setAAD(aad(userId, applicationId));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(ct, "base64")), decipher.final()]).toString("utf8");
    const parsed = consentSchema.safeParse(JSON.parse(plain));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
