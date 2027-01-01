/** One poll of the other GitHub new-grad lists (domain/github-lists.ts), then one round of matching and alerts. */
import { ensureGithubSource, storeGithubList, type ListSource } from "@/db/simplify-feed";
import { GITHUB_LISTS, parseGithubList, type GithubList } from "@/domain/github-lists";
import { actOnLists, readList, type ListFeedDeps } from "./list-read";

export const GITHUB_LISTS_INTERVAL_MS = 10 * 60_000;

export interface GithubListsReport {
  updated: number;
  unchanged: number;
  backingOff: number;
  failed: number;
  added: number;
  closed: number;
  alerts: number;
  autoQueued: number;
  firstHour: number;
  digests: number;
}

export async function runGithubLists(deps: ListFeedDeps): Promise<GithubListsReport> {
  const report: GithubListsReport = { updated: 0, unchanged: 0, backingOff: 0, failed: 0, added: 0, closed: 0, alerts: 0, autoQueued: 0, firstHour: 0, digests: 0 };
  const sources: { list: GithubList; source: ListSource }[] = [];
  for (const list of GITHUB_LISTS) sources.push({ list, source: await ensureGithubSource(deps.db, list) });

  for (const [i, { list, source }] of sources.entries()) {
    try {
      const reading = await readList(deps, {
        name: list.key,
        url: list.url,
        source,
        parse: parseGithubList,
        previous: async () => source.openJobCount,
        store: (rows, etag) => storeGithubList(deps.db, list, source, sources.slice(i + 1).map((s) => s.source.id), rows, etag, deps.now()),
      });
      report[reading.outcome === "backing_off" ? "backingOff" : reading.outcome] += 1;
      report.added += reading.added;
      report.closed += reading.closed;
    } catch (err) {
      // One list never stops the other.
      report.failed += 1;
      deps.log.error({ list: list.key, errName: err instanceof Error ? err.name : "unknown" }, "job list not stored");
    }
  }
  if (report.updated + report.unchanged > 0) await actOnLists(deps, report);
  deps.log.info(report, "github lists finished");
  return report;
}
