"use server";

import { revalidatePath } from "next/cache";
import { returnAnswered } from "@/lib/return-answered";
import { z } from "zod";
import { db } from "@/db";
import { releaseXray } from "@/db/xray";
import { saveAskAnswer } from "@/db/xray-ask";
import { heldGroups, liftHold } from "@/db/xray-batch";
import { applications } from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { INLINE_TEXT_MAX, INLINE_VALUES_MAX } from "@/domain/inline-fix";
import { getRunQueue } from "@/lib/queue-server";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";
import { enqueueOrWakeRun } from "@/queue/enqueue";

const answerSchema = z.object({
  key: z.string().min(1).max(2500),
  values: z.array(z.string().max(INLINE_TEXT_MAX)).min(1).max(INLINE_VALUES_MAX),
});

const ERRORS = {
  gone: "That question isn't waiting any more.",
  invalid: "Check the answer and try again.",
  not_saved: "That answer can't be saved for later. Answer it when the form is open.",
} as const;

export type AskAnswerResult = { ok: true; unblocked: number } | { ok: false; error: string };

/** The run job looks again by itself; this only saves it the wait. */
async function wake(rows: ReadonlyArray<{ applicationId: string; attemptCount: number }>): Promise<void> {
  for (const r of rows) await enqueueOrWakeRun(getRunQueue(), db, r.applicationId, r.attemptCount).catch(() => undefined);
}

function refresh(): void {
  for (const path of ["/review", "/review/xray", "/applications"]) revalidatePath(path);
}

export async function answerXrayAction(key: string, values: string[]): Promise<AskAnswerResult> {
  const { userId } = await verifySession();
  const input = answerSchema.safeParse({ key, values });
  if (!input.success) return { ok: false, error: ERRORS.invalid };
  const result = await saveAskAnswer(db, userId, reportKeyring(), input.data.key, input.data.values);
  if (!result.ok) return { ok: false, error: ERRORS[result.error] };
  await wake(result.woken);
  await returnAnswered(userId);
  refresh();
  return { ok: true, unblocked: result.woken.length };
}

/** Stop waiting for answers and run this one now. */
export async function runAnywayAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(formData.get("id"));
  if (!id.success || !(await releaseXray(db, userId, id.data))) return;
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
