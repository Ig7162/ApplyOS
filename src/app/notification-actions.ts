"use server";

import { db } from "@/db";
import { markNotificationsRead } from "@/db/feed";
import { verifySession } from "@/lib/session";

export async function markNotificationsReadAction(): Promise<void> {
  const { userId } = await verifySession();
  await markNotificationsRead(db, userId);
}
