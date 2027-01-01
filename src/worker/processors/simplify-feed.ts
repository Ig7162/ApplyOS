/** One poll of the SimplifyJobs new-grad list: store it, then match, alert and (opt-in) queue at once. */
import { countListed, ensureSimplifySource, storeSimplifyList } from "@/db/simplify-feed";
import { parseSimplifyList } from "@/domain/simplify-feed";
import { SIMPLIFY_LIST_URL } from "@/lib/simplify-fetch";
import { actOnLists, readList, type ListFeedDeps, type ListReading } from "./list-read";

export type SimplifyFeedDeps = ListFeedDeps;

export interface SimplifyFeedReport extends ListReading {
  alerts: number;
  autoQueued: number;
  firstHour: number;
  digests: number;
}

export async function runSimplifyFeed(deps: SimplifyFeedDeps): Promise<SimplifyFeedReport> {
  const source = await ensureSimplifySource(deps.db);
  const reading = await readList(deps, {
    name: "simplify",
    url: SIMPLIFY_LIST_URL,
    source,
    parse: parseSimplifyList,
    previous: () => countListed(deps.db),
    store: (rows, etag) => storeSimplifyList(deps.db, source, rows, etag, deps.now()),
  });
  const report: SimplifyFeedReport = { ...reading, alerts: 0, autoQueued: 0, firstHour: 0, digests: 0 };
  if (reading.outcome === "backing_off" || reading.outcome === "failed") return report;
  await actOnLists(deps, report);
  deps.log.info(report, "simplify feed finished");
  return report;
}
