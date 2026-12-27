import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/application-transitions";
import { mailConnections } from "@/db/schema";
import { decryptMailPassword, encryptMailPassword } from "@/lib/mail-crypto";
import type { VaultKeyring } from "@/lib/workday-crypto";

/** The verification inbox connection. Every function is scoped by `userId`. Never log an address or a password. */

export type MailStatus = (typeof mailConnections.$inferSelect)["status"];

/** What a page or action may hold: no ciphertext. */
export interface MailConnectionRow {
  address: string;
  enabled: boolean;
  status: MailStatus;
  lastCheckedAt: Date | null;
  lastUsedAt: Date | null;
}

export const mailAddressSchema = z.string().trim().max(254).pipe(z.email());
/** Google shows it in four groups; spaces are not part of it. */
export const appPasswordSchema = z
  .string()
  .max(64)
  .transform((v) => v.replace(/\s+/g, "").toLowerCase())
  .pipe(z.string().regex(/^[a-z]{16}$/));

const mine = (userId: string) => eq(mailConnections.userId, userId);

export async function getMailConnection(db: Db, userId: string): Promise<MailConnectionRow | null> {
  const [row] = await db
    .select({
      address: mailConnections.address, enabled: mailConnections.enabled, status: mailConnections.status,
      lastCheckedAt: mailConnections.lastCheckedAt, lastUsedAt: mailConnections.lastUsedAt,
    })
    .from(mailConnections)
    .where(mine(userId));
  return row ?? null;
}

/** Replaces any earlier connection. Throws a ZodError for a bad value, VaultKeyMissingError without a key. */
export async function saveMailConnection(db: Db, userId: string, input: { address: string; appPassword: string }, keyring: VaultKeyring | null): Promise<void> {
  const values = {
    address: mailAddressSchema.parse(input.address),
    password: encryptMailPassword(appPasswordSchema.parse(input.appPassword), userId, keyring),
    enabled: true,
    status: "UNTESTED" as const,
    lastCheckedAt: null,
    lastUsedAt: null,
  };
  await db
    .insert(mailConnections)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: mailConnections.userId, set: { ...values, updatedAt: new Date() } });
}

/** For the worker only. Null when there is none or no configured key reads it. */
export async function readMailCredentials(
  db: Db,
  userId: string,
  keyring: VaultKeyring | null,
): Promise<{ address: string; password: string; enabled: boolean; status: MailStatus } | null> {
  const [row] = await db
    .select({ address: mailConnections.address, envelope: mailConnections.password, enabled: mailConnections.enabled, status: mailConnections.status })
    .from(mailConnections)
    .where(mine(userId));
  if (!row) return null;
  const password = decryptMailPassword(row.envelope, userId, keyring);
  return password === null ? null : { address: row.address, password, enabled: row.enabled, status: row.status };
}

export async function setMailEnabled(db: Db, userId: string, enabled: boolean): Promise<void> {
  await db.update(mailConnections).set({ enabled, updatedAt: new Date() }).where(mine(userId));
}

export async function setMailStatus(db: Db, userId: string, status: MailStatus, options: { used?: boolean; now?: Date } = {}): Promise<void> {
  const now = options.now ?? new Date();
  await db
    .update(mailConnections)
    .set({ status, lastCheckedAt: now, updatedAt: now, ...(options.used ? { lastUsedAt: now } : {}) })
    .where(mine(userId));
}

/** Removes the address and the stored password. */
export async function deleteMailConnection(db: Db, userId: string): Promise<boolean> {
  const rows = await db.delete(mailConnections).where(mine(userId)).returning({ id: mailConnections.id });
  return rows.length > 0;
}

/** Re-encrypts rows still under a previous key. Counts only. */
export async function reencryptMailConnections(db: Db, keyring: VaultKeyring): Promise<{ rotated: number; current: number; unreadable: number }> {
  const out = { rotated: 0, current: 0, unreadable: 0 };
  const rows = await db.select({ userId: mailConnections.userId, envelope: mailConnections.password }).from(mailConnections);
  for (const r of rows) {
    if (r.envelope.kid === keyring.current.id) {
      out.current += 1;
      continue;
    }
    const password = decryptMailPassword(r.envelope, r.userId, keyring);
    if (password === null) {
      out.unreadable += 1;
      continue;
    }
    await db.update(mailConnections).set({ password: encryptMailPassword(password, r.userId, keyring), updatedAt: new Date() }).where(mine(r.userId));
    out.rotated += 1;
  }
  return out;
}
