"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { saveFeedSettings } from "@/db/feed";
import { setAutoWatchStartups } from "@/db/startups";
import { acceptSuggestion, addWatchCompany, removeWatchCompany, setWatchEnabled } from "@/db/watchlist";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { isOpsAdmin } from "@/lib/ops-access";
import { getJobFeedQueue, getJobSyncQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueJobFeedNow, enqueueStartupDiscoveryNow } from "@/queue/enqueue";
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

const autoWatch = z.enum(["on"]).nullable();

export async function saveAutoWatchAction(_prev: JobsFormState, formData: FormData): Promise<JobsFormState> {
  const { userId } = await verifySession();
  const parsed = autoWatch.safeParse(formData.get("autoWatch"));
  if (!parsed.success) return { error: "Invalid request." };
  await setAutoWatchStartups(db, userId, parsed.data === "on");
  revalidatePath("/jobs/watchlist");
  return { ok: true, message: "Saved." };
}

/** Admins only: the search reads a third-party list and writes to the company list everyone shares. */
export async function findStartupsNowAction(): Promise<JobsFormState> {
  const session = await verifySession();
  if (!(await isOpsAdmin(db, session))) return { error: "Only an admin can do that." };
  if (!env.STARTUP_DISCOVERY_ENABLED) return { error: "Startup discovery is switched off." };
  try {
    await enqueueStartupDiscoveryNow(getJobSyncQueue());
  } catch (err) {
    logger.warn({ err }, "could not queue startup discovery");
    return { error: "Couldn't start the search. Try again." };
  }
  return { ok: true, message: "Searching. New suggestions appear here as boards are found." };
}
