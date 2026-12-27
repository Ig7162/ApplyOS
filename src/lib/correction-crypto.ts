import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import type { EeoKeyring } from "./eeo-crypto";
import { reportEnvelopeSchema, type ReportEnvelope } from "./report-crypto";

/** AES-256-GCM for a corrected answer, with the EEO key ring like prepared answers. Errors never carry data. */

export interface CorrectionBinding {
  userId: string;
  labelKey: string;
  kind: string;
}
const aad = (b: CorrectionBinding): Buffer => Buffer.from(`applyos:correction:v1:${b.userId}:${b.kind}:${b.labelKey}`, "utf8");
const valuesSchema = z.array(z.string().min(1).max(300)).min(1).max(20);

export function encryptCorrection(values: string[], binding: CorrectionBinding, keyring: EeoKeyring): ReportEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyring.current.key, iv);
  cipher.setAAD(aad(binding));
  const ct = Buffer.concat([cipher.update(JSON.stringify(valuesSchema.parse(values)), "utf8"), cipher.final()]);
  return { v: 1, kid: keyring.current.id, iv: iv.toString("base64"), ct: ct.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

/** Null when no configured key can read it. */
export function decryptCorrection(stored: unknown, binding: CorrectionBinding, keyring: EeoKeyring | null): string[] | null {
  const envelope = reportEnvelopeSchema.safeParse(stored);
  if (!envelope.success || !keyring) return null;
  const { kid, iv, ct, tag } = envelope.data;
  const key = [keyring.current, ...keyring.previous].find((k) => k.id === kid);
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(iv, "base64"));
    decipher.setAAD(aad(binding));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(ct, "base64")), decipher.final()]).toString("utf8");
    const parsed = valuesSchema.safeParse(JSON.parse(plain));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
