/** Web Push subscriptions and the per-user switch. Every function is scoped by the owner. */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { pushSubscriptions, userSettings } from "@/db/schema";
import { deviceLabel, pushSubscriptionSchema } from "@/domain/push-subscription";

export const MAX_SUBSCRIPTIONS_PER_USER = 10;

export type StoredSubscription = Pick<typeof pushSubscriptions.$inferSelect, "id" | "endpoint" | "p256dh" | "auth">;

export class SubscriptionTakenError extends Error {
  constructor() {
    super("This subscription belongs to another account");
    this.name = "SubscriptionTakenError";
  }
}

/**
 * Stores this browser's subscription and switches push on. An endpoint another account registered moves here only when
 * the caller also holds its keys, which proves it is the same browser (someone signed in to a second account on it).
 */
export async function saveSubscription(db: Db, userId: string, raw: unknown, userAgent: string | null): Promise<void> {
  const { endpoint, keys } = pushSubscriptionSchema.parse(raw);
  const values = { userId, endpoint, p256dh: keys.p256dh, auth: keys.auth, userAgent: deviceLabel(userAgent), failureCount: 0 };
  const stored = await db
    .insert(pushSubscriptions)
    .values(values)
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: values,
      setWhere: sql`${pushSubscriptions.userId} = ${userId} or (${pushSubscriptions.p256dh} = ${keys.p256dh} and ${pushSubscriptions.auth} = ${keys.auth})`,
    })
    .returning({ id: pushSubscriptions.id });
  if (stored.length === 0) throw new SubscriptionTakenError();

  const extra = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(desc(pushSubscriptions.createdAt), desc(pushSubscriptions.id))
    .offset(MAX_SUBSCRIPTIONS_PER_USER);
  if (extra.length > 0) {
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), inArray(pushSubscriptions.id, extra.map((r) => r.id))));
  }
  await setPushEnabled(db, userId, true);
}

export async function removeSubscription(db: Db, userId: string, endpoint: string): Promise<void> {
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}

export async function listSubscriptions(db: Db, userId: string): Promise<StoredSubscription[]> {
  return db
    .select({ id: pushSubscriptions.id, endpoint: pushSubscriptions.endpoint, p256dh: pushSubscriptions.p256dh, auth: pushSubscriptions.auth })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));
}

export async function getPushEnabled(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.select({ on: userSettings.pushEnabled }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return row?.on ?? true;
}

export async function setPushEnabled(db: Db, userId: string, on: boolean): Promise<void> {
  await db
    .insert(userSettings)
    .values({ userId, pushEnabled: on })
    .onConflictDoUpdate({ target: userSettings.userId, set: { pushEnabled: on, updatedAt: new Date() } });
}

export async function recordPushSuccess(db: Db, userId: string, id: string, now: Date): Promise<void> {
  await db
    .update(pushSubscriptions)
    .set({ lastSuccessAt: now, failureCount: 0 })
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.id, id)));
}

export async function recordPushFailure(db: Db, userId: string, id: string): Promise<void> {
  await db
    .update(pushSubscriptions)
    .set({ failureCount: sql`${pushSubscriptions.failureCount} + 1` })
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.id, id)));
}

export async function deleteSubscriptionById(db: Db, userId: string, id: string): Promise<void> {
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.id, id)));
}
