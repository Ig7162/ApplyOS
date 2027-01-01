/**
 * Several applications at once, by the same rules as one row at a time. Owner-scoped. Nothing here submits, and a bulk
 * retry never answers "I checked it did not go through" for the user.
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { TransitionConflictError } from "@/db/application-transitions";
import { retryApplication, SubmitUnknownError } from "@/db/applications";
import { discardPrepared } from "@/db/prepared";
import { withRunSlot } from "@/db/run-quota";
import { applications, submissions } from "@/db/schema";
import type { BulkDiscardResult, BulkRetryCounts } from "@/domain/bulk";
import { pipelineStage } from "@/domain/pipeline";

async function owned(db: Db, userId: string, id: string) {
  const [row] = await db
    .select({ status: applications.status, failureCode: applications.failureCode, humanActionReason: applications.humanActionReason })
    .from(applications)
    .where(and(eq(applications.id, id), eq(applications.userId, userId)))
    .limit(1);
  if (!row) return null;
  const [press] = await db.select({ id: submissions.id }).from(submissions).where(and(eq(submissions.applicationId, id), eq(submissions.userId, userId))).limit(1);
  return { ...row, pressed: press !== undefined };
}

export async function bulkDiscard(db: Db, userId: string, ids: readonly string[]): Promise<BulkDiscardResult> {
  const result: BulkDiscardResult = { discarded: 0, skipped: 0 };
  for (const id of new Set(ids)) {
    const app = await owned(db, userId, id);
    if (app && !app.pressed && (await discardPrepared(db, userId, id))) result.discarded += 1;
    else result.skipped += 1;
  }
  return result;
}

export interface BulkRetryResult extends BulkRetryCounts {
  /** The caller enqueues these. */
  queued: { id: string; attemptCount: number }[];
}

export async function bulkRetry(db: Db, userId: string, ids: readonly string[], now = new Date()): Promise<BulkRetryResult> {
  const result: BulkRetryResult = { retried: 0, maybeSent: 0, skipped: 0, capped: 0, queued: [] };
  for (const id of new Set(ids)) {
    const app = await owned(db, userId, id);
    if (app && (app.pressed || app.failureCode === "SUBMIT_UNKNOWN") && app.status === "FAILED") {
      result.maybeSent += 1;
      continue;
    }
    if (!app || pipelineStage(app) !== "failed") {
      result.skipped += 1;
      continue;
    }
    try {
      const slot = await withRunSlot(db, userId, now, () => retryApplication(db, userId, id), (a) => a !== null);
      if (!slot.allowed) result.capped += 1;
      else if (!slot.value) result.skipped += 1;
      else {
        result.retried += 1;
        result.queued.push({ id: slot.value.id, attemptCount: slot.value.attemptCount });
      }
    } catch (err) {
      if (err instanceof SubmitUnknownError) result.maybeSent += 1;
      else if (err instanceof TransitionConflictError) result.skipped += 1;
      else throw err;
    }
  }
  return result;
}
