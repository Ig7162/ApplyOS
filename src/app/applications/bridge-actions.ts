"use server";

import { z } from "zod";
import { db } from "@/db";
import { findKnownCompany } from "@/db/job-bridge";
import { addWatchCompany } from "@/db/watchlist";
import { resolveBridge, type BridgeResolution } from "@/lib/job-bridge-resolver";
import { logger } from "@/lib/logger";
import { getJobFeedQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueJobFeedNow } from "@/queue/enqueue";

// The LinkedIn/Indeed link itself is never sent here: only what to look for.
const querySchema = z.object({
  company: z.string().trim().min(1, "Required").max(200),
  title: z.string().trim().min(1, "Required").max(200),
  location: z.string().trim().max(200),
});

export interface BridgeState {
  fieldErrors?: Record<string, string[] | undefined>;
  company?: string;
  result?: BridgeResolution;
}

export async function findOnCompanySiteAction(_prev: BridgeState, formData: FormData): Promise<BridgeState> {
  await verifySession();
  const parsed = querySchema.safeParse({
    company: formData.get("company"),
    title: formData.get("title"),
    location: formData.get("location") ?? "",
  });
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  const known = await findKnownCompany(db, parsed.data.company);
  const result = await resolveBridge(parsed.data, known, { fetch, now: () => new Date(), timeoutMs: 10_000 });
  return { company: parsed.data.company, result };
}

export interface WatchState {
  message?: string;
  error?: string;
}

const boardSchema = z.object({ ats: z.enum(["GREENHOUSE", "LEVER", "ASHBY"]), token: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

export async function watchFromBridgeAction(_prev: WatchState, formData: FormData): Promise<WatchState> {
  const { userId } = await verifySession();
  const parsed = boardSchema.safeParse({ ats: formData.get("ats"), token: formData.get("token") });
  if (!parsed.success) return { error: "Couldn't watch that company." };
  const added = await addWatchCompany(db, userId, `${parsed.data.ats.toLowerCase()}:${parsed.data.token}`);
  if (added.kind !== "added") return { error: added.kind === "limit" ? "The watchlist is full." : added.error };
  try {
    await enqueueJobFeedNow(getJobFeedQueue());
  } catch (err) {
    logger.warn({ err }, "could not queue a feed poll");
  }
  return { message: `Watching ${added.name}.` };
}
