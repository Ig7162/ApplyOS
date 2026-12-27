import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { preparedAnswersSchema, type PreparedAnswer } from "@/domain/prepared";
import type { EeoKeyring } from "./eeo-crypto";
import { reportEnvelopeSchema, type ReportEnvelope } from "./report-crypto";

/** AES-256-GCM for prepared answers, with the EEO key ring. Errors never carry data. */

export type PreparedEnvelope = ReportEnvelope;

/** Binds a ciphertext to one application of one user (every later attempt may read it). */
export interface PreparedBinding {
  userId: string;
  applicationId: string;
}
const aad = (b: PreparedBinding): Buffer => Buffer.from(`applyos:prepared:v1:${b.userId}:${b.applicationId}`, "utf8");

export function encryptPrepared(answers: PreparedAnswer[], binding: PreparedBinding, keyring: EeoKeyring): PreparedEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyring.current.key, iv);
  cipher.setAAD(aad(binding));
  const ct = Buffer.concat([cipher.update(JSON.stringify(preparedAnswersSchema.parse(answers)), "utf8"), cipher.final()]);
  return { v: 1, kid: keyring.current.id, iv: iv.toString("base64"), ct: ct.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

/** Null when no configured key can read it. */
export function decryptPrepared(stored: unknown, binding: PreparedBinding, keyring: EeoKeyring | null): PreparedAnswer[] | null {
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
    const parsed = preparedAnswersSchema.safeParse(JSON.parse(plain));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
