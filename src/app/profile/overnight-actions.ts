"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { releaseAllHeld, saveOvernightSettings } from "@/db/overnight";
import { logger } from "@/lib/logger";
import { getRunQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueOrWakeRun } from "@/queue/enqueue";

// Server Actions are public endpoints: the session is verified here and only the caller's rows are touched.

export interface OvernightFormState {
  ok?: boolean;
  error?: string;
  started?: number;
}

export async function saveOvernightAction(_prev: OvernightFormState, formData: FormData): Promise<OvernightFormState> {
  const { userId } = await verifySession();
  const field = (name: string) => formData.get(name) ?? undefined;
  try {
    await saveOvernightSettings(db, userId, {
      enabled: formData.get("enabled") === "on",
      start: field("start"),
      end: field("end"),
      timeZone: field("timeZone"),
      maxPerNight: field("maxPerNight"),
      source: field("source"),
      fitThreshold: field("fitThreshold"),
      parallel: field("parallel"),
    });
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    return { error: err.issues[0]?.message ?? "Check the values." };
  }
  revalidatePath("/profile");
  return { ok: true };
}

/** "Run them now": stop holding everything queued for tonight. */
export async function runHeldNowAction(): Promise<OvernightFormState> {
  const { userId } = await verifySession();
  const held = await releaseAllHeld(db, userId);
  for (const h of held) {
    try {
      await enqueueOrWakeRun(getRunQueue(), db, h.applicationId, h.attemptCount);
    } catch (err) {
      // The reaper enqueues a queued application that has no job.
      logger.warn({ errName: err instanceof Error ? err.name : "unknown", applicationId: h.applicationId }, "enqueue failed");
    }
  }
  revalidatePath("/profile");
  return { started: held.length };
}
