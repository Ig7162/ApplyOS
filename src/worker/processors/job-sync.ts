import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import {
  closeStalePostings,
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
  /** A source synced more recently than this is skipped on a scheduled run. */
  readonly minAgeMs: number;
  /** Same rule for a forced run ("Refresh now"): a floor, not zero, so repeated presses do almost nothing. */
  readonly forceMinAgeMs: number;
  /** Open postings not seen for this many days are closed after the source loop. */
  readonly postingStaleDays: number;
  /** Pause between sources, so one run never hammers the job boards. */
  readonly gapMs: number;
  readonly maxSourcesPerRun: number;
}

/** Forced runs still skip sources read within this long. */
export const FORCED_SYNC_MIN_AGE_MS = 10 * 60_000;

export interface JobSyncReport {
  sources: number;
  ok: number;
  failed: number;
  staleClosed: number;
  users: number;
}

/**
 * Reads each due company job list, stores the postings, then refreshes every user's matches. A failing source never
 * stops the run; its error code is recorded and it is switched off after repeated failures. Logs counts only.
 */
export async function runJobSync(deps: JobSyncDeps, force: boolean): Promise<JobSyncReport> {
  await ensureStarterSources(deps.db);
  const start = deps.now();
  const minAgeMs = force ? Math.min(deps.forceMinAgeMs, deps.minAgeMs) : deps.minAgeMs;
  const due = await listDueSources(deps.db, start, minAgeMs, deps.maxSourcesPerRun);
  const report: JobSyncReport = { sources: due.length, ok: 0, failed: 0, staleClosed: 0, users: 0 };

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

  const sweepAt = deps.now();
  report.staleClosed = await closeStalePostings(deps.db, new Date(sweepAt.getTime() - deps.postingStaleDays * 24 * 60 * 60_000), sweepAt);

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
