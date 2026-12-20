import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import {
  closeUnseenPostings,
  ensureStarterSources,
  listDueSources,
  listUsersWithSearch,
  recordSourceFailure,
  recordSourceSuccess,
  runMatchingForUser,
  upsertPostings,
} from "@/db/jobs";
import { fetchJobSource, type FetcherDeps } from "@/lib/ats-fetchers";

export interface JobSyncDeps {
  readonly db: Db;
  readonly log: Logger;
  readonly fetcher: FetcherDeps;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  /** A source synced more recently than this is skipped (unless forced). */
  readonly minAgeMs: number;
  /** Pause between sources, so one run never hammers the job boards. */
  readonly gapMs: number;
  readonly maxSourcesPerRun: number;
}

export interface JobSyncReport {
  sources: number;
  ok: number;
  failed: number;
  users: number;
}

/**
 * Reads each due company job list, stores the postings, then refreshes every user's matches. A failing source never
 * stops the run; its error code is recorded and it is switched off after repeated failures. Logs counts only.
 */
export async function runJobSync(deps: JobSyncDeps, force: boolean): Promise<JobSyncReport> {
  await ensureStarterSources(deps.db);
  const start = deps.now();
  const due = await listDueSources(deps.db, start, deps.minAgeMs, force, deps.maxSourcesPerRun);
  const report: JobSyncReport = { sources: due.length, ok: 0, failed: 0, users: 0 };

  for (const source of due) {
    const seenAt = deps.now();
    try {
      const outcome = await fetchJobSource(source.ats, source.slug, deps.fetcher);
      if (outcome.ok) {
        await upsertPostings(deps.db, source.id, outcome.postings, seenAt);
        if (outcome.complete) await closeUnseenPostings(deps.db, source.id, seenAt);
        await recordSourceSuccess(deps.db, source.id, seenAt);
        report.ok += 1;
      } else {
        await recordSourceFailure(deps.db, source.id, outcome.code, seenAt);
        report.failed += 1;
      }
    } catch (err) {
      deps.log.error({ err, sourceId: source.id }, "job source sync crashed");
      await recordSourceFailure(deps.db, source.id, "NETWORK", seenAt).catch(() => undefined);
      report.failed += 1;
    }
    await deps.sleep(deps.gapMs);
  }

  for (const userId of await listUsersWithSearch(deps.db)) {
    try {
      await runMatchingForUser(deps.db, userId, deps.now());
      report.users += 1;
    } catch (err) {
      deps.log.error({ err, userId }, "job matching failed");
    }
  }
  deps.log.info(report, "job sync finished");
  return report;
}
