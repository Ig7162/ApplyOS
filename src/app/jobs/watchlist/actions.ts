"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import { saveFeedSettings } from "@/db/feed";
import { setAutoWatchStartups } from "@/db/startups";
import { watchNames } from "@/db/watch-names";
import { acceptSuggestion, addWatchCompany, listWatchCompanies, moveWatchToBoard, removeWatchCompany, setWatchEnabled } from "@/db/watchlist";
import { isWatchAts } from "@/domain/watch-url";
import { env } from "@/lib/env";
import { findCurrentBoard } from "@/lib/job-bridge-resolver";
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
  if (intent === "remove") {
    if ((await getDemoSettings(db, userId)).on) return;
    await removeWatchCompany(db, userId, id);
  }
  else if (intent === "accept") {
    if (await acceptSuggestion(db, userId, id)) await pollSoon();
  } else await setWatchEnabled(db, userId, id, intent === "enable");
  revalidatePath("/jobs/watchlist");
}

const DEMO = "Turn demo mode off to change the watchlist.";
const siteName = (ats: string) => ats.charAt(0) + ats.slice(1).toLowerCase();

/** Looks for a watched company's current board, when the one on record is gone, and moves the watch to it. */
export async function findBoardAction(_prev: JobsFormState, formData: FormData): Promise<JobsFormState> {
  const { userId } = await verifySession();
  if ((await getDemoSettings(db, userId)).on) return { error: DEMO };
  const id = z.string().uuid().safeParse(formData.get("id"));
  const row = id.success ? (await listWatchCompanies(db, userId)).find((r) => r.id === id.data) : undefined;
  // The server decides what is looked for: only the caller's own watch whose board is gone.
  if (!row || row.suggested || row.lastStatus !== "NOT_FOUND" || !isWatchAts(row.ats)) return { error: "Nothing to look for here. Refresh the page." };
  const name = (await watchNames(db, [row])).get(row.id) ?? row.name;
  const result = await findCurrentBoard(name, { ats: row.ats, token: row.token }, { fetch, now: () => new Date(), timeoutMs: 10_000 });
  if (result.kind === "unreachable") return { error: "Couldn't reach the job boards. Try again later." };
  if (result.kind === "none") return { error: "Couldn't find a current job board for this company." };
  const moved = await moveWatchToBoard(db, userId, row.id, result.board, result.publishedName);
  if (moved === "not_found") return { error: "Nothing to look for here. Refresh the page." };
  if (moved === "full") return { error: "The watchlist is full." };
  await pollSoon();
  revalidatePath("/jobs/watchlist");
  const where = `${siteName(result.board.ats)} (${result.board.token})`;
  return {
    ok: true,
    message: moved === "already_watched"
      ? `You already watch it on ${where}, so this row was removed.`
      : `Found it on ${where}.${result.publishedName ? "" : " Check that it is the same company."}`,
  };
}

export async function removeBrokenWatchAction(_prev: JobsFormState, formData: FormData): Promise<JobsFormState> {
  const { userId } = await verifySession();
  if ((await getDemoSettings(db, userId)).on) return { error: DEMO };
  const id = z.string().uuid().safeParse(formData.get("id"));
  if (!id.success) return { error: "Invalid request." };
  await removeWatchCompany(db, userId, id.data);
  revalidatePath("/jobs/watchlist");
  return { ok: true };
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
