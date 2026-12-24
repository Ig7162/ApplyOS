"use server";

import { z } from "zod";
import { db } from "@/db";
import { getBriefView, requestBrief, type BriefView } from "@/lib/company-brief-service";
import { getRedis, getResumeTailorQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueCompanyBrief } from "@/queue/company-brief";

const idSchema = z.string().uuid();

export async function generateBriefAction(applicationId: string): Promise<BriefView | null> {
  const { userId } = await verifySession();
  const id = idSchema.safeParse(applicationId);
  if (!id.success) return null;
  return requestBrief({ db, redis: getRedis(), enqueue: (u, a) => enqueueCompanyBrief(getResumeTailorQueue(), u, a) }, userId, id.data);
}

export async function readBriefAction(applicationId: string): Promise<BriefView | null> {
  const { userId } = await verifySession();
  const id = idSchema.safeParse(applicationId);
  return id.success ? getBriefView(db, getRedis(), userId, id.data) : null;
}
