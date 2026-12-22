"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { saveFeedSettings } from "@/db/feed";
import { acceptSuggestion, addWatchCompany, removeWatchCompany, setWatchEnabled } from "@/db/watchlist";
import { logger } from "@/lib/logger";
import { getJobFeedQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueJobFeedNow } from "@/queue/enqueue";
import type { JobsFormState } from "../actions";

async function pollSoon(): Promise<void> {
  try {
    await enqueueJobFeedNow(getJobFeedQueue());
  } catch (err) {
    logger.warn({ err }, "could not queue a feed poll");
  }
}

export async function addWatchAction(_prev: JobsFormState, formData: FormData): Promise<JobsFormState> {
  const { userId } = await verifySession();
  const raw = formData.get("link");
  const result = await addWatchCompany(db, userId, typeof raw === "string" ? raw : "");
  if (result.kind === "invalid") return { fieldErrors: { link: [result.error] } };
  if (result.kind === "limit") return { error: "The watchlist is full." };
  await pollSoon();
  revalidatePath("/jobs/watchlist");
  return { ok: true, message: `Watching ${result.name}.` };
}

const rowAction = z.object({ id: z.string().uuid(), intent: z.enum(["enable", "disable", "remove", "accept"]) });

export async function watchRowAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const parsed = rowAction.safeParse({ id: formData.get("id"), intent: formData.get("intent") });
  if (!parsed.success) return;
  const { id, intent } = parsed.data;
  if (intent === "remove") await removeWatchCompany(db, userId, id);
  else if (intent === "accept") {
    if (await acceptSuggestion(db, userId, id)) await pollSoon();
  } else await setWatchEnabled(db, userId, id, intent === "enable");
  revalidatePath("/jobs/watchlist");
}

export async function saveFeedSettingsAction(_prev: JobsFormState, formData: FormData): Promise<JobsFormState> {
  const { userId } = await verifySession();
  await saveFeedSettings(db, userId, { emailAlerts: formData.get("emailAlerts") === "on", autoQueue: formData.get("autoQueue") === "on" });
  revalidatePath("/jobs/watchlist");
  return { ok: true, message: "Saved." };
}
