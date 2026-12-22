import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { fillReportEntriesSchema, type FillReportEntry } from "@/domain/fill-report";
import type { EeoKeyring } from "./eeo-crypto";

/** AES-256-GCM for run report entries, with the EEO key ring. Errors never carry data. */

export const reportEnvelopeSchema = z.object({ v: z.literal(1), kid: z.string(), iv: z.string(), ct: z.string(), tag: z.string() });
export type ReportEnvelope = z.infer<typeof reportEnvelopeSchema>;
export type StoredReportEntries = ReportEnvelope | FillReportEntry[];

/** Binds a ciphertext to one application attempt of one user. */
export interface ReportBinding {
  userId: string;
  applicationId: string;
  attempt: number;
}
const aad = (b: ReportBinding): Buffer => Buffer.from(`applyos:run-report:v1:${b.userId}:${b.applicationId}:${b.attempt}`, "utf8");

export function encryptReport(entries: FillReportEntry[], binding: ReportBinding, keyring: EeoKeyring): ReportEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyring.current.key, iv);
  cipher.setAAD(aad(binding));
  const ct = Buffer.concat([cipher.update(JSON.stringify(fillReportEntriesSchema.parse(entries)), "utf8"), cipher.final()]);
  return { v: 1, kid: keyring.current.id, iv: iv.toString("base64"), ct: ct.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

/** Null when no configured key can read it (missing, rotated away, tampered or moved to another row). */
export function decryptReport(envelope: ReportEnvelope, binding: ReportBinding, keyring: EeoKeyring | null): FillReportEntry[] | null {
  const key = keyring ? [keyring.current, ...keyring.previous].find((k) => k.id === envelope.kid) : undefined;
  if (!key) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(envelope.iv, "base64"));
    decipher.setAAD(aad(binding));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(envelope.ct, "base64")), decipher.final()]).toString("utf8");
    const parsed = fillReportEntriesSchema.safeParse(JSON.parse(plain));
    return parsed.success ? parsed.data : null;
  } catch {
    // Unreadable is an answer, not a crash; the reason could quote the data, so it is dropped.
    return null;
  }
}
