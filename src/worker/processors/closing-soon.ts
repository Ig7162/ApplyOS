/**
 * Every 15 minutes: re-rank the run jobs still waiting by how soon their posting is likely to close, and fail the ones
 * whose posting closed a day or more ago before they ever started. Running jobs are not touched. Logs counts only.
 */
import { listVacationers } from "@/db/vacation";
import { eq } from "drizzle-orm";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { estimateByUrl, failAsClosed } from "@/db/closing-soon";
import { speedForApplications } from "@/db/outcomes";
import { applications } from "@/db/schema";
import { failsAsClosed } from "@/domain/closing-soon";
import { queuePriority } from "@/domain/fast-lane";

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
      id: applications.id, userId: applications.userId, url: applications.jobUrlNormalized, startedAt: applications.startedAt,
      attemptCount: applications.attemptCount, fastLane: applications.fastLane, returnUrgentUntil: applications.returnUrgentUntil,
    })
    .from(applications)
    .where(eq(applications.status, "QUEUED"));
  const estimates = await estimateByUrl(deps.db, queued.map((q) => q.url), now);
  const report = { reprioritized: 0, closed: 0 };
  // Speed comes from each user's own outcomes, so it is read one user at a time.
  const fast = new Set<string>();
  for (const userId of new Set(queued.map((q) => q.userId))) {
    const speeds = await speedForApplications(deps.db, userId, queued.filter((q) => q.userId === userId).map((q) => q.id));
    for (const [id, s] of speeds) if (s.speed === "fast") fast.add(id);
  }

  const away = await listVacationers(deps.db, now);
  for (const app of queued) {
    try {
      const estimate = estimates.get(app.url) ?? null;
      const job = await deps.queue.getJob(app.id);
      if (!away.has(app.userId) && failsAsClosed(app, estimate, now)) {
        if (!(await failAsClosed(deps.db, app.id))) continue;
        report.closed += 1;
        // Left behind, the job would block a retry under the same id until it woke up.
        await job?.remove().catch(() => {});
        continue;
      }
      if (!job || !WAITING.has(await job.getState())) continue;
      const priority = queuePriority(app, now, estimate?.urgency ?? null, fast.has(app.id));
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
