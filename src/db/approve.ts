/**
 * "Looks good" on a saved form. It only has the form filled again, held open for Submit: nothing is sent by it, and
 * automatic submission leaves such a form alone. Approved is exactly what was on screen, so anything that differs after
 * the refill is shown as changed (db/run-reports.ts). Every function is scoped by `userId`.
 */
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { listPrepared, resumePrepared } from "@/db/prepared";
import { markReportSeen } from "@/db/run-reports";
import { applications } from "@/db/schema";
import { mayApprove } from "@/domain/approve-form";
import type { EeoKeyring } from "@/lib/eeo-crypto";

export type ApproveResult = { ok: true; id: string; attemptCount: number } | { ok: false; error: string };

export const APPROVE_CHANGED = "This one changed since you opened it. Look again, then press Looks good.";
export const APPROVE_NOT_NOW = "This one can't be filled again from here. Open it instead.";

/** `savedAt`: the report on the card when the button was pressed. The caller enqueues the job. */
export async function approvePrepared(db: Db, userId: string, applicationId: string, savedAt: Date, keyring: EeoKeyring | null): Promise<ApproveResult> {
  const [item] = await listPrepared(db, userId, applicationId);
  if (!item || !mayApprove(item)) return { ok: false, error: APPROVE_NOT_NOW };
  // Refused when the report is another one by now, or holds nothing to compare with later.
  if (!(await markReportSeen(db, userId, applicationId, savedAt, keyring))) return { ok: false, error: APPROVE_CHANGED };
  const app = await resumePrepared(db, userId, applicationId, { approved: true });
  return app ? { ok: true, id: app.id, attemptCount: app.attemptCount } : { ok: false, error: APPROVE_NOT_NOW };
}

/** Approved forms still on their way: waiting for a browser, or being filled. */
export async function listRefilling(db: Db, userId: string): Promise<{ id: string; company: string }[]> {
  return db
    .select({ id: applications.id, company: applications.company })
    .from(applications)
    .where(and(eq(applications.userId, userId), isNotNull(applications.approvedAt), inArray(applications.status, ["QUEUED", "RUNNING"])))
    .orderBy(asc(applications.queuedAt), asc(applications.id));
}
