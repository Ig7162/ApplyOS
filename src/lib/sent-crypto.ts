import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { sentAnswersSchema, type SentAnswers } from "@/domain/sent-record";
import type { EeoKeyring } from "./eeo-crypto";
import type { ReportEnvelope } from "./report-crypto";

/** AES-256-GCM for the record of what was sent, with the report (EEO) key ring. Errors never carry data. */

export interface SentBinding {
  userId: string;
  applicationId: string;
}
const aad = (b: SentBinding): Buffer => Buffer.from(`applyos:sent-record:v1:${b.userId}:${b.applicationId}`, "utf8");

export function encryptSent(answers: SentAnswers, binding: SentBinding, keyring: EeoKeyring): ReportEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyring.current.key, iv);
  cipher.setAAD(aad(binding));
  const ct = Buffer.concat([cipher.update(JSON.stringify(sentAnswersSchema.parse(answers)), "utf8"), cipher.final()]);
  return { v: 1, kid: keyring.current.id, iv: iv.toString("base64"), ct: ct.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

/** Null when no configured key can read it. */
export function decryptSent(envelope: ReportEnvelope, binding: SentBinding, keyring: EeoKeyring | null): SentAnswers | null {
  const key = keyring ? [keyring.current, ...keyring.previous].find((k) => k.id === envelope.kid) : undefined;
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(envelope.iv, "base64"));
    decipher.setAAD(aad(binding));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(envelope.ct, "base64")), decipher.final()]).toString("utf8");
    return sentAnswersSchema.safeParse(JSON.parse(plain)).data ?? null;
  } catch {
    return null;
  }
}
