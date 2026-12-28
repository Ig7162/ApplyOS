"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { listLiveRuns, saveSubmitLock } from "@/db/submit-lock";
import { logger } from "@/lib/logger";
import { getRedis } from "@/lib/queue-server";
import { APP_STATUS_CHANNEL } from "@/lib/redis";
import { verifySession } from "@/lib/session";

export interface SubmitLockFormState {
  ok?: boolean;
}

/** A public endpoint: the session is verified here and only the caller's settings are written. */
export async function saveSubmitLockAction(_prev: SubmitLockFormState, formData: FormData): Promise<SubmitLockFormState> {
  const { userId } = await verifySession();
  await saveSubmitLock(db, userId, formData.get("enabled") === "on");
  // The gateway reads the lock again on every status message, so an open live view loses (or regains) control at once.
  // Without the message its own poll does the same within seconds.
  try {
    const redis = getRedis();
    for (const run of await listLiveRuns(db, userId)) await redis.publish(APP_STATUS_CHANNEL, JSON.stringify(run));
  } catch (err) {
    logger.warn({ err }, "could not announce the submit lock");
  }
  revalidatePath("/", "layout");
  return { ok: true };
}
