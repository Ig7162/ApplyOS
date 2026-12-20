"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import {
  addJobSource,
  queueJobMatches,
  runMatchingForUser,
  saveJobCriteria,
  setMatchStatus,
} from "@/db/jobs";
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
  await saveJobCriteria(db, userId, parsed.criteria);
  const report = await runMatchingForUser(db, userId, new Date());
  revalidatePath("/jobs");
  return { ok: true, message: `Saved. ${report.matched} matching roles right now.` };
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

/** The two buttons under the list: intent "queue" or "dismiss" or "save". */
export async function jobMatchesAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const parsed = ids.safeParse(formData.getAll("ids").filter((v): v is string => typeof v === "string"));
  if (!parsed.success || parsed.data.length === 0) return;
  const intent = formData.get("intent");

  if (intent === "dismiss") await setMatchStatus(db, userId, parsed.data, "DISMISSED");
  else if (intent === "save") await setMatchStatus(db, userId, parsed.data, "SAVED");
  else if (intent === "queue") {
    const result = await queueJobMatches(db, userId, parsed.data);
    for (const q of result.queued) {
      try {
        await enqueueApplicationRun(getRunQueue(), db, q.applicationId, q.attemptCount);
      } catch (err) {
        logger.warn({ err, applicationId: q.applicationId }, "enqueue failed; reaper will retry");
      }
    }
  }
  revalidatePath("/jobs");
  revalidatePath("/applications");
}
