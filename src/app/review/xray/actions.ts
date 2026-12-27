"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { markRunAnyway } from "@/db/site-readiness";
import { releaseXray } from "@/db/xray";
import { heldGroups, liftHold } from "@/db/xray-batch";
import { applications } from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { getRunQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueOrWakeRun } from "@/queue/enqueue";

/** The run job looks again by itself; this only saves it the wait. */
async function wake(rows: ReadonlyArray<{ applicationId: string; attemptCount: number }>): Promise<void> {
  for (const r of rows) await enqueueOrWakeRun(getRunQueue(), db, r.applicationId, r.attemptCount).catch(() => undefined);
}

function refresh(): void {
  for (const path of ["/review", "/review/questions", "/applications"]) revalidatePath(path);
}

/** Run this one now: stop waiting for answers, and lift a "not ready" hold. */
export async function runAnywayAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(formData.get("id"));
  if (!id.success || (await loadDemo(db, userId)).on) return;
  const lifted = await markRunAnyway(db, userId, id.data);
  if (!(await releaseXray(db, userId, id.data)) && !lifted) return;
  const rows = await db
    .select({ applicationId: applications.id, attemptCount: applications.attemptCount })
    .from(applications)
    .where(and(eq(applications.id, id.data), eq(applications.userId, userId), eq(applications.status, "QUEUED")));
  await wake(rows);
  refresh();
  revalidatePath(`/applications/${id.data}/live`);
}

/** The way out of a group held after a bad test run. */
export async function liftHoldAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const input = z.object({ family: z.string().min(1).max(300), how: z.enum(["all", "test"]) }).safeParse({ family: formData.get("family"), how: formData.get("how") });
  if (!input.success) return;
  const group = (await heldGroups(db, userId)).find((g) => g.family === input.data.family);
  if (!group || !(await liftHold(db, userId, group.family, input.data.how))) return;
  const rows = await db
    .select({ applicationId: applications.id, attemptCount: applications.attemptCount })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.status, "QUEUED"), inArray(applications.id, group.applicationIds)));
  await wake(rows);
  refresh();
}
