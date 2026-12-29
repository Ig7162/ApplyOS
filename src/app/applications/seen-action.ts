"use server";

import { z } from "zod";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import { markReportSeen } from "@/db/run-reports";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

const input = z.object({ id: z.string().uuid(), savedAt: z.string().max(40).pipe(z.coerce.date()) });

/** A review page showed these answers to the user: the next review compares with them (db/run-reports.ts). */
export async function markSeenAction(applicationId: string, savedAt: string): Promise<void> {
  const { userId } = await verifySession();
  const parsed = input.safeParse({ id: applicationId, savedAt });
  if (!parsed.success || (await getDemoSettings(db, userId)).on) return;
  await markReportSeen(db, userId, parsed.data.id, parsed.data.savedAt, reportKeyring());
}
