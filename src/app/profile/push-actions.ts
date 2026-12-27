"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { db } from "@/db";
import { removeSubscription, saveSubscription, setPushEnabled, SubscriptionTakenError } from "@/db/push-subscriptions";
import { pushEndpointSchema } from "@/domain/push-subscription";
import { testMessage } from "@/domain/push-messages";
import { logger } from "@/lib/logger";
import { createPushSender, type PushResult } from "@/lib/push";
import { loadPushEnv } from "@/lib/push-env";
import { verifySession } from "@/lib/session";

export interface PushActionResult {
  ok: boolean;
  message: string;
}

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

export async function subscribePushAction(subscription: unknown): Promise<PushActionResult> {
  const { userId } = await verifySession();
  if (!loadPushEnv().vapid) return { ok: false, message: "Push notifications are not set up on the server." };
  try {
    await saveSubscription(db, userId, subscription, (await headers()).get("user-agent"));
  } catch (err) {
    if (err instanceof z.ZodError) return { ok: false, message: "This browser's push service is not supported." };
    if (err instanceof SubscriptionTakenError) return { ok: false, message: "This device is registered to another account." };
    throw err;
  }
  revalidatePath("/profile");
  return { ok: true, message: "Notifications are on for this device." };
}

export async function unsubscribePushAction(endpoint: string): Promise<PushActionResult> {
  const { userId } = await verifySession();
  const parsed = pushEndpointSchema.safeParse(endpoint);
  if (!parsed.success) return { ok: false, message: "Unknown device." };
  await removeSubscription(db, userId, parsed.data);
  return { ok: true, message: "Notifications are off for this device." };
}

export async function setPushEnabledAction(on: boolean): Promise<PushActionResult> {
  const { userId } = await verifySession();
  const parsed = z.boolean().safeParse(on);
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  await setPushEnabled(db, userId, parsed.data);
  revalidatePath("/profile");
  return { ok: true, message: parsed.data ? "Notifications are on." : "Notifications are paused on all your devices." };
}

const SKIPPED: Record<NonNullable<PushResult["skipped"]>, string> = {
  not_configured: "Push notifications are not set up on the server.",
  disabled: "Notifications are paused. Turn them on first.",
  no_devices: "No device is subscribed yet.",
  error: "Could not send. Try again.",
};

export async function sendTestPushAction(): Promise<PushActionResult> {
  const { userId } = await verifySession();
  const send = createPushSender({ db, vapid: loadPushEnv().vapid, log: logger });
  const result = await send(userId, testMessage());
  if (result.skipped) return { ok: false, message: SKIPPED[result.skipped] };
  if (result.sent === 0) return { ok: false, message: "No device accepted it. Turn notifications on again on your phone." };
  return { ok: true, message: `Sent to ${result.sent} ${result.sent === 1 ? "device" : "devices"}.` };
}
