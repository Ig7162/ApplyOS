/**
 * "I agree - tick this box" given while no form is open: stored for ONE application's very next run, for 24 h, and
 * deleted the moment a run takes it. Never learned, grouped or given to a model. Scoped by `userId`.
 */
import { and, eq, lt } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { consentGrants } from "@/db/schema";
import { decryptConsent, encryptConsent, type ConsentText } from "@/lib/consent-crypto";
import type { EeoKeyring } from "@/lib/eeo-crypto";

export const CONSENT_TTL_MS = 24 * 60 * 60_000;

export async function saveConsentGrant(
  db: Db,
  userId: string,
  applicationId: string,
  forAttempt: number,
  text: ConsentText,
  keyring: EeoKeyring,
  now = new Date(),
): Promise<void> {
  const row = { forAttempt, envelope: encryptConsent(text, userId, applicationId, keyring), createdAt: now };
  await db
    .insert(consentGrants)
    .values({ userId, applicationId, ...row })
    .onConflictDoUpdate({ target: consentGrants.applicationId, set: row, setWhere: eq(consentGrants.userId, userId) });
}

/** Removes the grant and returns it only if it was for this run and is still fresh. A second call finds nothing. */
export async function takeConsentGrant(
  db: Db,
  userId: string,
  applicationId: string,
  attempt: number,
  keyring: EeoKeyring | null,
  now = new Date(),
): Promise<ConsentText | null> {
  const [row] = await db
    .delete(consentGrants)
    .where(and(eq(consentGrants.applicationId, applicationId), eq(consentGrants.userId, userId)))
    .returning();
  if (!row || row.forAttempt !== attempt || now.getTime() - row.createdAt.getTime() > CONSENT_TTL_MS) return null;
  return decryptConsent(row.envelope, userId, applicationId, keyring);
}

export async function deleteExpiredConsents(db: Db, now = new Date()): Promise<void> {
  await db.delete(consentGrants).where(lt(consentGrants.createdAt, new Date(now.getTime() - CONSENT_TTL_MS)));
}
