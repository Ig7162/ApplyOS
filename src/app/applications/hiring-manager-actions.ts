"use server";

import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { noteRequestSchema } from "@/domain/hiring-manager";
import { demoHiringView } from "@/lib/demo-hiring";
import { getHiringView, requestFind, requestNote, type HiringView } from "@/lib/hiring-manager-service";
import { getRedis, getResumeTailorQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueHiringFind, enqueueHiringNote } from "@/queue/hiring-manager";

const idSchema = z.string().uuid();

export async function findPeopleAction(applicationId: string): Promise<HiringView | null> {
  const { userId } = await verifySession();
  const id = idSchema.safeParse(applicationId);
  if (!id.success) return null;
  const view = await requestFind({ db, redis: getRedis(), enqueue: (u, a) => enqueueHiringFind(getResumeTailorQueue(), u, a) }, userId, id.data);
  return demoHiringView(await loadDemo(db, userId), view);
}

export async function readPeopleAction(applicationId: string): Promise<HiringView | null> {
  const { userId } = await verifySession();
  const id = idSchema.safeParse(applicationId);
  return id.success ? demoHiringView(await loadDemo(db, userId), await getHiringView(db, getRedis(), userId, id.data)) : null;
}

export async function writeNoteAction(applicationId: string, input: unknown): Promise<{ view: HiringView | null } | { error: string }> {
  const { userId } = await verifySession();
  const id = idSchema.safeParse(applicationId);
  if (!id.success) return { error: "Invalid request." };
  if ((await loadDemo(db, userId)).on) return { error: "Turn demo mode off to write a note." };
  const request = noteRequestSchema.safeParse(input);
  if (!request.success) return { error: request.error.issues[0]?.message ?? "Invalid request." };
  const view = await requestNote(
    { db, redis: getRedis(), enqueue: (u, a, r) => enqueueHiringNote(getResumeTailorQueue(), u, a, r) },
    userId,
    id.data,
    request.data,
  );
  return { view };
}
