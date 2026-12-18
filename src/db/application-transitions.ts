import { and, eq, inArray, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { applicationEvents, applications, type Application, type ApplicationStatus } from "./schema";
import type * as schemaNs from "./schema";
import { eventMetadataSchema } from "./types";
import { buildTransitionPatch, type TransitionInput } from "@/domain/application-transition";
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

    const conditions = [eq(applications.id, p.id), eq(applications.status, p.from)];
    if (p.expectedAttempt !== undefined) conditions.push(eq(applications.attemptCount, p.expectedAttempt));

    const rows = await tx
      .update(applications)
      .set(set as Partial<Application>)
      .where(and(...conditions))
      .returning();
    if (rows.length === 0) throw new TransitionConflictError(p.id, p.from, p.to);

    await tx.insert(applicationEvents).values({
      applicationId: p.id,
      fromStatus: p.from,
      toStatus: p.to,
      actor: p.actor,
      message: p.message,
      metadata,
    });
    return rows[0];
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
