import { and, eq, inArray } from "drizzle-orm";
import type { Queue } from "bullmq";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { failOutreachSend } from "@/db/outreach-transitions";
import { outreachDrafts } from "@/db/schema";
import { OutreachTransitionError } from "@/domain/outreach-status";
import { enqueueOutreachSend, outreachSendJobId } from "@/queue/enqueue";

export interface ReconcileOutreachRow {
  readonly id: string;
  readonly status: "APPROVED" | "SENDING";
  readonly contentVersion: number;
  readonly approvedAt: Date | null;
  readonly sendingStartedAt: Date | null;
  readonly hasJob: boolean;
}

export interface ReconcileOutreachConfig {
  readonly sendDelayMs: number;
  readonly sendingTimeoutMs: number;
  /** Extra time after the undo window before an approved email without a job counts as lost. */
  readonly graceMs?: number;
  /** Stop re-enqueueing something approved this long ago. */
  readonly maxAgeMs?: number;
}

export type ReconcileOutreachAction =
  | { readonly kind: "FAIL_STUCK_SEND"; readonly id: string }
  | { readonly kind: "REENQUEUE"; readonly id: string; readonly version: number };

const DAY_MS = 24 * 60 * 60_000;

/** Pure decision function; the I/O wrapper below executes it. */
export function decideOutreachReconcile(
  rows: readonly ReconcileOutreachRow[],
  now: Date,
  config: ReconcileOutreachConfig,
): ReconcileOutreachAction[] {
  const grace = config.graceMs ?? 120_000;
  const maxAge = config.maxAgeMs ?? DAY_MS;
  const actions: ReconcileOutreachAction[] = [];
  for (const row of rows) {
    if (row.status === "SENDING") {
      if (row.sendingStartedAt && now.getTime() - row.sendingStartedAt.getTime() > config.sendingTimeoutMs) {
        actions.push({ kind: "FAIL_STUCK_SEND", id: row.id });
      }
      continue;
    }
    if (row.hasJob || !row.approvedAt) continue;
    const age = now.getTime() - row.approvedAt.getTime();
    if (age > config.sendDelayMs + grace && age < maxAge) {
      actions.push({ kind: "REENQUEUE", id: row.id, version: row.contentVersion });
    }
  }
  return actions;
}

export interface ReconcileOutreachDeps {
  db: Db;
  outreachQueue: Queue;
  log: Logger;
  config: ReconcileOutreachConfig;
}

export async function runOutreachReconcile(d: ReconcileOutreachDeps, now = new Date()): Promise<void> {
  const [approved, sending] = await Promise.all([
    d.db
      .select({
        id: outreachDrafts.id,
        contentVersion: outreachDrafts.contentVersion,
        approvedAt: outreachDrafts.approvedAt,
        sendingStartedAt: outreachDrafts.sendingStartedAt,
      })
      .from(outreachDrafts)
      .where(and(eq(outreachDrafts.status, "APPROVED"), eq(outreachDrafts.channel, "EMAIL"))),
    d.db
      .select({
        id: outreachDrafts.id,
        contentVersion: outreachDrafts.contentVersion,
        approvedAt: outreachDrafts.approvedAt,
        sendingStartedAt: outreachDrafts.sendingStartedAt,
      })
      .from(outreachDrafts)
      .where(inArray(outreachDrafts.status, ["SENDING"])),
  ]);

  const rows: ReconcileOutreachRow[] = [
    ...(await Promise.all(
      approved.map(async (r) => ({
        ...r,
        status: "APPROVED" as const,
        hasJob: Boolean(await d.outreachQueue.getJob(outreachSendJobId(r.id, r.contentVersion))),
      })),
    )),
    ...sending.map((r) => ({ ...r, status: "SENDING" as const, hasJob: true })),
  ];

  for (const action of decideOutreachReconcile(rows, now, d.config)) {
    try {
      if (action.kind === "FAIL_STUCK_SEND") {
        d.log.warn({ draftId: action.id }, "reaper: failing outreach stuck in SENDING (delivery unknown)");
        await failOutreachSend(
          d.db,
          action.id,
          "The worker stopped while sending. It may or may not have been delivered.",
          "SYSTEM",
        );
      } else {
        d.log.warn({ draftId: action.id }, "reaper: re-enqueueing approved outreach that lost its job");
        await enqueueOutreachSend(d.outreachQueue, action.id, action.version, 0);
      }
    } catch (err) {
      if (err instanceof OutreachTransitionError) continue; // state moved on; fine
      d.log.error({ err, action: action.kind }, "outreach reaper action failed");
    }
  }
}
