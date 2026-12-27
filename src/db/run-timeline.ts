import { and, asc, eq, isNotNull, isNull, lt } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, runSteps, type ApplicationStatus } from "@/db/schema";
import { RUN_END_KINDS, waitingMs, type StepCounts, type StepKind } from "@/domain/run-timeline";

export const SNAPSHOT_RETENTION_DAYS = 30;
/** Steps hold no values; they are kept a year so the analytics have history. */
export const STEP_RETENTION_DAYS = 365;

export type NewRunStep = typeof runSteps.$inferInsert;

export async function insertRunSteps(db: Db, rows: NewRunStep[]): Promise<void> {
  if (rows.length > 0) await db.insert(runSteps).values(rows).onConflictDoNothing();
}

export interface TimelineStep {
  seq: number;
  at: Date;
  /** Milliseconds since the attempt's first step, for playback. */
  offsetMs: number;
  kind: StepKind;
  label: string | null;
  counts: StepCounts | null;
  acted: boolean | null;
  /**
   * Storage key of a screenshot, or null. Server only: turn it into a link with
   * `/api/files/${signStorageKey(storageSigningSecret(), key, 300)}`; never send the key itself to the browser.
   */
  snapshotKey: string | null;
}

export interface RunTimeline {
  applicationId: string;
  status: ApplicationStatus;
  attempt: number;
  /** Every attempt that has steps, oldest first. */
  attempts: number[];
  steps: TimelineStep[];
  startedAt: Date | null;
  /** Null while the attempt is running (or its worker died without recording an end). */
  endedAt: Date | null;
  /** Time spent in waits that have ended. */
  waitingMs: number;
  /** The latest counts. */
  counts: StepCounts | null;
}

/**
 * The timeline of one attempt (default: the newest one with steps), for its owner only. Null when the application is not
 * this user's. An application with no recorded steps has an empty `steps`.
 */
export async function getRunTimeline(db: Db, userId: string, applicationId: string, attempt?: number): Promise<RunTimeline | null> {
  const [app] = await db
    .select({ status: applications.status, attempt: applications.attemptCount })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!app) return null;
  const rows = await db
    .select()
    .from(runSteps)
    .where(and(eq(runSteps.userId, userId), eq(runSteps.applicationId, applicationId)))
    .orderBy(asc(runSteps.attempt), asc(runSteps.seq));
  const attempts = [...new Set(rows.map((r) => r.attempt))];
  const chosen = attempt ?? attempts.at(-1) ?? app.attempt;
  const own = rows.filter((r) => r.attempt === chosen);
  const startedAt = own[0]?.at ?? null;
  return {
    applicationId,
    status: app.status,
    attempt: chosen,
    attempts,
    steps: own.map((r) => ({
      seq: r.seq,
      at: r.at,
      offsetMs: startedAt ? r.at.getTime() - startedAt.getTime() : 0,
      kind: r.kind,
      label: r.label,
      counts: r.counts,
      acted: r.acted,
      snapshotKey: r.snapshotKey,
    })),
    startedAt,
    endedAt: own.findLast((r) => RUN_END_KINDS.has(r.kind))?.at ?? null,
    waitingMs: waitingMs(own),
    counts: own.findLast((r) => r.counts)?.counts ?? null,
  };
}

const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

/** Retention across all users: screenshot files older than 30 days, then steps older than a year. */
export async function deleteOldRunSteps(db: Db, remove: (key: string) => Promise<void>, now = new Date()): Promise<{ snapshots: number; steps: number }> {
  const rows = await db
    .select({ id: runSteps.id, key: runSteps.snapshotKey })
    .from(runSteps)
    .where(and(lt(runSteps.at, daysBefore(now, SNAPSHOT_RETENTION_DAYS)), isNotNull(runSteps.snapshotKey)))
    .limit(500);
  for (const row of rows) {
    if (row.key) await remove(row.key);
    await db.update(runSteps).set({ snapshotKey: null }).where(eq(runSteps.id, row.id));
  }
  // A row that still points at a file stays until the file is gone.
  const gone = await db
    .delete(runSteps)
    .where(and(lt(runSteps.at, daysBefore(now, STEP_RETENTION_DAYS)), isNull(runSteps.snapshotKey)))
    .returning({ id: runSteps.id });
  return { snapshots: rows.length, steps: gone.length };
}
