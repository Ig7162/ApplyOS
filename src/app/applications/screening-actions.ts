"use server";

import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getRedis, getResumeTailorQueue } from "@/lib/queue-server";
import { reportKeyring } from "@/lib/report-keyring";
import { getScreeningView, requestScreening, type ScreeningView } from "@/lib/screening-panel-service";
import { verifySession } from "@/lib/session";
import { enqueueScreeningPanel } from "@/queue/screening-panel";

const idSchema = z.string().uuid();

export async function runScreeningAction(applicationId: string): Promise<ScreeningView | null> {
  const { userId } = await verifySession();
  const id = idSchema.safeParse(applicationId);
  if (!id.success) return null;
  const view = await requestScreening(
    { db, redis: getRedis(), keyring: reportKeyring(), enqueue: (u, a) => enqueueScreeningPanel(getResumeTailorQueue(), u, a) },
    userId,
    id.data,
  );
  return (await loadDemo(db, userId)).mask(view);
}

export async function readScreeningAction(applicationId: string): Promise<ScreeningView | null> {
  const { userId } = await verifySession();
  const id = idSchema.safeParse(applicationId);
  return id.success ? (await loadDemo(db, userId)).mask(await getScreeningView(db, getRedis(), userId, id.data, reportKeyring())) : null;
}
