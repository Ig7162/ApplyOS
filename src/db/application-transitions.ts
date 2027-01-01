import { and, eq, inArray, sql, isNotNull } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { applicationEvents, applications, preparedApplications, submissions, type Application, type ApplicationStatus } from "./schema";
import type * as schemaNs from "./schema";
import { eventMetadataSchema } from "./types";
import { buildTransitionPatch, SUBMIT_UNKNOWN_MESSAGE, type TransitionInput } from "@/domain/application-transition";
import { LIVE_STATUSES } from "@/domain/application-status";

export type Db = PgDatabase<PgQueryResultHKT, typeof schemaNs>;

export class TransitionConflictError extends Error {
  constructor(
    readonly applicationId: string,
    readonly from: ApplicationStatus,
    readonly to: ApplicationStatus,
  ) {
    super(`Transition ${from} -> ${to} for application ${applicationId} lost a race or is illegal for current state`);
    this.name = "TransitionConflictError";
  }
}

export interface TransitionParams extends TransitionInput {
  id: string;
  from: ApplicationStatus;
  to: ApplicationStatus;
  actor: "SYSTEM" | "WORKER" | "USER";
  /** Fence: only apply if attempt_count still equals this (guards stale jobs from earlier attempts). */
  expectedAttempt?: number;
  message?: string;
  metadata?: Record<string, unknown>;
  /** Called after commit, e.g. to PUBLISH on Redis. Errors are swallowed. */
  onCommitted?: (app: Application) => void | Promise<void>;
}

/** Compare-and-swap status change plus an application_events row, in one transaction. */
export async function transitionApplication(db: Db, p: TransitionParams): Promise<Application> {
  const patch = buildTransitionPatch(p.from, p.to, p);
  const metadata = eventMetadataSchema.parse(p.metadata ?? {});

  const updated = await db.transaction(async (tx) => {
    const set: Record<string, unknown> = { ...patch.set };
    if (patch.startedAtIfNull) set.startedAt = sql`coalesce(${applications.startedAt}, now())`;
    if (patch.incrementAttempt) set.attemptCount = sql`${applications.attemptCount} + 1`;

    // Anything the user queues again themselves (retry, "Open & finish") runs now, not tonight.
    if (p.to === "QUEUED" && p.actor === "USER") {
      set.overnightHold = false;
      set.overnightNight = null;
      set.autoReturn = false;
      set.returnUrgentUntil = null;
    }
    // A run that came back by itself stays one through restarts and retries of it.
    if (p.to === "QUEUED" && metadata.autoReturn === true) {
      set.autoReturn = true;
      set.overnightHold = false;
      set.overnightNight = null;
    }

    const conditions = [eq(applications.id, p.id), eq(applications.status, p.from)];
    if (p.expectedAttempt !== undefined) conditions.push(eq(applications.attemptCount, p.expectedAttempt));

    const rows = await tx
      .update(applications)
      .set(set as Partial<Application>)
      .where(and(...conditions))
      .returning();
    if (rows.length === 0) throw new TransitionConflictError(p.id, p.from, p.to);
    let row = rows[0];

    // The double-submit guard, for every path at once. Read after the UPDATE: the row lock orders it behind a Submit
    // claim in progress (claimSubmit locks the same row).
    if (p.to === "FAILED" || (p.to === "QUEUED" && p.actor !== "USER")) {
      const [pressed] = await tx
        .select({ id: submissions.id })
        .from(submissions)
        .where(eq(submissions.applicationId, p.id))
        .limit(1);
      if (pressed) {
        // Only the user may queue it again (retryApplication asks them to check first).
        if (p.to === "QUEUED") throw new TransitionConflictError(p.id, p.from, p.to);
        const [marked] = await tx
          .update(applications)
          .set({ failureCode: "SUBMIT_UNKNOWN", failureReason: SUBMIT_UNKNOWN_MESSAGE })
          .where(eq(applications.id, p.id))
          .returning();
        row = marked;
      }
    }

    // A discarded form queued again starts fresh, as if its saved answers had been removed at once.
    if (p.to === "QUEUED") await tx.delete(preparedApplications).where(and(eq(preparedApplications.applicationId, p.id), isNotNull(preparedApplications.discardedAt)));

    // A submitted application has no use for its saved answers.
    if (p.to === "SUBMITTED") await tx.delete(preparedApplications).where(eq(preparedApplications.applicationId, p.id));

    await tx.insert(applicationEvents).values({
      applicationId: p.id,
      fromStatus: p.from,
      toStatus: p.to,
      actor: p.actor,
      message: p.message,
      metadata,
    });
    return row;
  });

  if (p.onCommitted) {
    try {
      await p.onCommitted(updated);
    } catch {
      /* notification is best-effort */
    }
  }
  return updated;
}

/** Non-status update of runner bookkeeping; only while live and for the expected attempt. */
export async function updateLiveRunnerFields(
  db: Db,
  id: string,
  attempt: number,
  fields: Partial<Pick<Application, "containerId" | "runnerHost" | "vncWsPort">>,
): Promise<Application> {
  const rows = await db
    .update(applications)
    .set(fields)
    .where(
      and(
        eq(applications.id, id),
        eq(applications.attemptCount, attempt),
        inArray(applications.status, [...LIVE_STATUSES]),
      ),
    )
    .returning();
  if (rows.length === 0) throw new Error(`updateLiveRunnerFields: application ${id} is not live for attempt ${attempt}`);
  return rows[0];
}
