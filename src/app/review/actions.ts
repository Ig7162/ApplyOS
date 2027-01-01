"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { discardPrepared, restoreArchived, resumePrepared } from "@/db/prepared";
import { logger } from "@/lib/logger";
import { getRunQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueApplicationRun } from "@/queue/enqueue";

// Server Actions are public endpoints: the session is verified here and the queries are owner-scoped.

const id = z.string().uuid();

/** "Open & finish": refill the parked form and pause at the review. Not counted against the daily run cap again. */
export async function openPreparedAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(formData.get("id"));
  if (!parsed.success) return;
  const app = await resumePrepared(db, userId, parsed.data);
  if (!app) {
    revalidatePath("/review");
    return;
  }
  // Best effort: if Redis is down the row stays QUEUED and the reaper re-enqueues it.
  try {
    await enqueueApplicationRun(getRunQueue(), db, app.id, app.attemptCount);
  } catch (err) {
    logger.warn({ err, applicationId: app.id }, "enqueue failed; reaper will retry");
  }
  revalidatePath("/review");
  revalidatePath("/applications");
  redirect(`/applications/${app.id}/live`);
}

export async function discardPreparedAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(formData.get("id"));
  if (!parsed.success) return;
  await discardPrepared(db, userId, parsed.data);
  revalidatePath("/review");
  revalidatePath("/applications");
  revalidatePath(`/applications/${parsed.data}/live`);
}

/** Out of the archive in one tap (domain/archive.ts). */
export async function restoreArchivedAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(formData.get("id"));
  if (!parsed.success) return;
  await restoreArchived(db, userId, parsed.data);
  revalidatePath("/review");
  revalidatePath("/applications");
  revalidatePath(`/applications/${parsed.data}/live`);
}
