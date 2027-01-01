import type { Redis } from "ioredis";
import { z } from "zod";
import type { PendingWorkdayChoice } from "@/domain/workday-account";

/**
 * The user's answer to the account card of a PREPARED application, kept for the run that reopens it. One per user,
 * application and tenant; read once (GETDEL); gone after two hours.
 */
const choiceSchema = z.enum(["CREATE_ACCOUNT", "USE_SAVED_ACCOUNT", "OWN_SIGN_IN"]);
export const PENDING_CHOICE_TTL_S = 2 * 60 * 60;

const key = (userId: string, applicationId: string, tenantHost: string) => `applyos:workday:choice:${userId}:${applicationId}:${tenantHost}`;

export async function savePendingChoice(redis: Redis, userId: string, applicationId: string, tenantHost: string, choice: PendingWorkdayChoice): Promise<void> {
  await redis.set(key(userId, applicationId, tenantHost), choice, "EX", PENDING_CHOICE_TTL_S);
}

export async function takePendingChoice(redis: Redis, userId: string, applicationId: string, tenantHost: string): Promise<PendingWorkdayChoice | null> {
  return choiceSchema.safeParse(await redis.getdel(key(userId, applicationId, tenantHost))).data ?? null;
}

export async function clearPendingChoice(redis: Redis, userId: string, applicationId: string, tenantHost: string): Promise<void> {
  await redis.del(key(userId, applicationId, tenantHost));
}
