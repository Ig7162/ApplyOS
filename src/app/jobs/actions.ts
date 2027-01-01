"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import {
  addJobSource,
  queueJobMatches,
  runMatchingForUser,
  setMatchStatus,
} from "@/db/jobs";
import { markMatchesSeen } from "@/db/feed";
import { deleteSearch, saveSearch } from "@/db/job-searches";
import { getCompanyCap } from "@/db/company-cap";
import { companyCapMessage } from "@/domain/company-cap";
import { getOvernightSettings, queueForTonight } from "@/db/overnight";
import { dailyCapMessage, dailyRunCapSchema, getDailyRunCap, setDailyRunCap } from "@/db/run-quota";
import { logger } from "@/lib/logger";
import { getJobSyncQueue, getRunQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueApplicationRun, enqueueJobSyncNow } from "@/queue/enqueue";
import { parseCriteriaForm } from "./criteria-form";

export interface JobsFormState {
  ok?: boolean;
  message?: string;
  error?: string;
  fieldErrors?: Record<string, string[] | undefined>;
}

const ids = z.array(z.string().uuid()).max(200);

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

export async function saveCriteriaAction(_prev: JobsFormState, formData: FormData): Promise<JobsFormState> {
  const { userId } = await verifySession();
  const parsed = parseCriteriaForm(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors };
  const id = z.string().uuid().safeParse(formData.get("searchId"));
  const name = formData.get("searchName");
  const saved = await saveSearch(db, userId, { id: id.success ? id.data : undefined, name: typeof name === "string" ? name : "", criteria: parsed.criteria });
  if (!saved.ok) return { error: saved.error };
  const report = await runMatchingForUser(db, userId, new Date());
  revalidatePath("/jobs");
  return { ok: true, message: `Saved. ${report.matched} matching roles right now.` };
}

export async function deleteSearchAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(formData.get("id"));
  if (!id.success || !(await deleteSearch(db, userId, id.data))) return;
  await runMatchingForUser(db, userId, new Date());
  redirect("/jobs");
}

export async function addCompanyAction(_prev: JobsFormState, formData: FormData): Promise<JobsFormState> {
  await verifySession();
  const raw = formData.get("company");
  const result = await addJobSource(db, typeof raw === "string" ? raw : "");
  switch (result.kind) {
    case "invalid":
      return { fieldErrors: { company: [result.error] } };
    case "limit":
      return { error: "The company list is full." };
    case "exists":
      await requestRefresh();
      return { ok: true, message: `${result.label} is already on the list; it will be re-checked.` };
    case "created":
      await requestRefresh();
      revalidatePath("/jobs");
      return { ok: true, message: `Added ${result.label}. New roles appear after the next refresh (a minute or two).` };
  }
}

async function requestRefresh(): Promise<boolean> {
  try {
    await enqueueJobSyncNow(getJobSyncQueue());
    return true;
  } catch (err) {
    logger.warn({ err }, "could not queue a job refresh");
    return false;
  }
}

export async function refreshJobsAction(): Promise<void> {
  await verifySession();
  await requestRefresh();
  revalidatePath("/jobs");
}

/** The buttons over the list: intent "queue", "tonight", "dismiss" or "save". */
export async function jobMatchesAction(_prev: JobsFormState, formData: FormData): Promise<JobsFormState> {
  const { userId } = await verifySession();
  const parsed = ids.safeParse(formData.getAll("ids").filter((v): v is string => typeof v === "string"));
  if (!parsed.success) return { error: "Select at most 200 roles at a time." };
  if (parsed.data.length === 0) return { error: "Select at least one role." };
  const intent = formData.get("intent");

  let state: JobsFormState = {};
  if (intent === "dismiss") await setMatchStatus(db, userId, parsed.data, "DISMISSED");
  else if (intent === "save") await setMatchStatus(db, userId, parsed.data, "SAVED");
  else if (intent === "queue" || intent === "tonight") {
    const tonight = intent === "tonight";
    // Checked first: queued rows that cannot be held would sit with no run job.
    if (tonight && !(await getOvernightSettings(db, userId)).enabled) return { error: "Overnight batch mode is off. Turn it on under Profile, Automation." };
    // A batch from the list counts toward the per-company cap; one role chosen by itself is never refused.
    const result = await queueJobMatches(db, userId, parsed.data, new Date(), { companyCap: parsed.data.length > 1 && !formData.has("single") });
    for (const q of result.queued) {
      // Held for tonight: no run job, the overnight scheduler makes it.
      if (tonight) {
        await queueForTonight(db, userId, q.applicationId);
        continue;
      }
      try {
        await enqueueApplicationRun(getRunQueue(), db, q.applicationId, q.attemptCount);
      } catch (err) {
        logger.warn({ err, applicationId: q.applicationId }, "enqueue failed; reaper will retry");
      }
    }
    if (result.noProfile) return { error: "Save your profile first (Profile & resume), then queue applications." };
    const parts = [`Queued ${result.queued.length}${tonight ? " for tonight" : ""}.`];
    if (result.skipped > 0) parts.push(`${result.skipped} skipped (already queued or not automatable).`);
    if (result.companyCapped > 0) parts.push(companyCapMessage(result.companyCapped, await getCompanyCap(db, userId)));
    const limit = result.capped > 0 ? `${result.capped} not queued. ${dailyCapMessage(await getDailyRunCap(db, userId))}` : undefined;
    state = { ok: true, message: parts.join(" "), error: limit };
  }
  revalidatePath("/jobs");
  revalidatePath("/applications");
  return state;
}

export async function saveRunCapAction(_prev: JobsFormState, formData: FormData): Promise<JobsFormState> {
  const { userId } = await verifySession();
  const parsed = dailyRunCapSchema.safeParse(formData.get("dailyRunCap"));
  if (!parsed.success) return { error: "Enter a number from 1 to 100." };
  await setDailyRunCap(db, userId, parsed.data);
  revalidatePath("/jobs");
  return { ok: true, message: "Saved." };
}

/** Clears the NEW badge for matches that were just shown. No revalidate, so the badge stays on this view. */
export async function markMatchesSeenAction(matchIds: string[]): Promise<void> {
  const { userId } = await verifySession();
  const parsed = ids.safeParse(matchIds);
  if (parsed.success) await markMatchesSeen(db, userId, parsed.data);
}
