"use server";

import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { noteUserActivity } from "@/db/prepared";
import { getRedis } from "@/lib/queue-server";
import { noteViewer } from "@/lib/redis";
import { verifySession } from "@/lib/session";

/** The question, ready or live page is open and in use (domain/hold-policy.ts). Stores only a time, for 30 s. */
export async function notePresenceAction(applicationId: string): Promise<void> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(applicationId);
  if (!id.success) return;
  const app = await getOwnedLiveSummary(db, userId, id.data);
  if (app?.status === "AWAITING_HUMAN") await noteViewer(getRedis(), id.data);
  // A saved one the user is looking at is not left behind (owner-scoped; does nothing for any other state).
  else if (app?.status === "FAILED") await noteUserActivity(db, userId, id.data);
}
