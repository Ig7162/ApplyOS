/**
 * Every 15 minutes: re-rank the run jobs still waiting by how soon their posting is likely to close, and fail the ones
 * whose posting closed a day or more ago before they ever started. Running jobs are not touched. Logs counts only.
 */
import { eq } from "drizzle-orm";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { estimateByUrl, failAsClosed } from "@/db/closing-soon";
import { applications } from "@/db/schema";
import { failsAsClosed } from "@/domain/closing-soon";
import { runPriority } from "@/domain/fast-lane";

/** The parts of a BullMQ job and queue used here. */
export interface WaitingJob {
  readonly priority?: number;
  getState(): Promise<string>;
  changePriority(opts: { priority: number }): Promise<void>;
  remove(): Promise<void>;
}

export interface ClosingSoonDeps {
  readonly db: Db;
  readonly log: Logger;
  readonly now: () => Date;
  readonly queue: { getJob(id: string): Promise<WaitingJob | undefined> };
}

const WAITING = new Set(["waiting", "prioritized", "delayed"]);

export async function runClosingSoon(deps: ClosingSoonDeps): Promise<{ reprioritized: number; closed: number }> {
  const now = deps.now();
  const queued = await deps.db
    .select({
      id: applications.id, url: applications.jobUrlNormalized, startedAt: applications.startedAt,
      attemptCount: applications.attemptCount, fastLane: applications.fastLane,
    })
    .from(applications)
    .where(eq(applications.status, "QUEUED"));
  const estimates = await estimateByUrl(deps.db, queued.map((q) => q.url), now);
  const report = { reprioritized: 0, closed: 0 };

  for (const app of queued) {
    try {
      const estimate = estimates.get(app.url) ?? null;
      const job = await deps.queue.getJob(app.id);
      if (failsAsClosed(app, estimate, now)) {
        if (!(await failAsClosed(deps.db, app.id))) continue;
        report.closed += 1;
        // Left behind, the job would block a retry under the same id until it woke up.
        await job?.remove().catch(() => {});
        continue;
      }
      if (!job || !WAITING.has(await job.getState())) continue;
      const priority = runPriority(app.fastLane, estimate?.urgency ?? null);
      if (job.priority === priority) continue;
      await job.changePriority({ priority });
      report.reprioritized += 1;
    } catch (err) {
      // It may have been picked up or removed just now; the next pass looks again.
      deps.log.warn({ errName: err instanceof Error ? err.name : "unknown", applicationId: app.id }, "closing-soon refresh skipped one");
    }
  }
  if (report.reprioritized > 0 || report.closed > 0) deps.log.info(report, "closing-soon refresh");
  return report;
}
