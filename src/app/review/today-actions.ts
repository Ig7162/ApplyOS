"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { closeChecklist, getFirstWeekFacts, markVisit } from "@/db/today";
import { firstWeek } from "@/domain/today";
import { loadPushEnv } from "@/lib/push-env";
import { verifySession } from "@/lib/session";

/** Today was on screen: the next visit's news begins here. A finished checklist is put away for good. */
export async function markVisitAction(): Promise<void> {
  const { userId } = await verifySession();
  await markVisit(db, userId);
  if (firstWeek(await getFirstWeekFacts(db, userId, { push: loadPushEnv().vapid !== null })) === null) await closeChecklist(db, userId);
}

export async function dismissChecklistAction(): Promise<void> {
  const { userId } = await verifySession();
  await closeChecklist(db, userId);
  revalidatePath("/review");
}
