/** One reading of one GitHub job list: fetch (ETag, backoff), parse, refuse a broken page, store. */
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { listUsersWithSearch, runMatchingForUser } from "@/db/jobs";
import { mergeAllListTwins, recordListFailure, recordListUnchanged, type ListSource, type ListStoreReport } from "@/db/simplify-feed";
import { mergeTheirStackTwins } from "@/db/theirstack";
import type { SimplifyList, SimplifyRow } from "@/domain/simplify-feed";
import type { FetchLike } from "@/lib/ats-fetchers";
import { fetchJobList } from "@/lib/simplify-fetch";
import { actForUser, backoffMs, type ActDeps, type JobFeedReport } from "./job-feed";

export interface ListFeedDeps extends ActDeps {
  readonly log: Logger;
  readonly db: Db;
  readonly fetch: FetchLike;
  readonly token?: string;
  readonly intervalMs: number;
  readonly random?: () => number;
}

export interface ListReader {
  readonly name: string;
  readonly url: string;
  readonly source: ListSource;
  readonly parse: (text: string, now: Date) => SimplifyList;
  /** How many roles the list held before this reading. */
  readonly previous: () => Promise<number>;
  readonly store: (rows: readonly SimplifyRow[], etag: string | null) => Promise<ListStoreReport>;
}

/** A reading with far fewer roles than before is a broken page, not that many roles closing. */
const MIN_KEPT_SHARE = 0.3;
const GUARD_ABOVE = 20;

export interface ListReading extends ListStoreReport {
  outcome: "updated" | "unchanged" | "backing_off" | "failed";
  rows: number;
}

export async function readList(deps: ListFeedDeps, list: ListReader): Promise<ListReading> {
  const reading: ListReading = { outcome: "unchanged", rows: 0, added: 0, closed: 0 };
  const now = deps.now();
  const { source } = list;
  if (source.backoffUntil && source.backoffUntil > now) return { ...reading, outcome: "backing_off" };

  const fail = async (code: string, retryAfterMs: number | null): Promise<ListReading> => {
    const failures = source.failures + 1;
    const wait = backoffMs(failures, deps.intervalMs, retryAfterMs, (deps.random ?? Math.random)());
    await recordListFailure(deps.db, source.id, code, failures, new Date(now.getTime() + wait), now);
    deps.log.warn({ list: list.name, code, failures }, "job list not read");
    return { ...reading, outcome: "failed" };
  };

  const res = await fetchJobList(list.url, { fetch: deps.fetch, now, etag: source.etag, token: deps.token });
  if (res.kind === "error") return fail(res.code, res.retryAfterMs);
  if (res.kind === "not_modified") {
    await recordListUnchanged(deps.db, source, now);
    return reading;
  }
  const parsed = list.parse(res.text, now);
  const before = await list.previous();
  if (parsed.rows.length === 0 || (before > GUARD_ABOVE && parsed.rows.length < before * MIN_KEPT_SHARE)) return fail("BAD_RESPONSE", null);
  return { ...(await list.store(parsed.rows, res.etag)), outcome: "updated", rows: parsed.rows.length };
}

/** After a poll: one posting per role, then match, alert and (opt-in) queue. */
export async function actOnLists(
  deps: ListFeedDeps,
  report: Pick<JobFeedReport, "alerts" | "autoQueued" | "firstHour" | "digests"> & { added: number },
): Promise<void> {
  const now = deps.now();
  await mergeAllListTwins(deps.db, now);
  // A role TheirStack reported first is a list's or a company board's now.
  await mergeTheirStackTwins(deps.db, now);
  for (const userId of await listUsersWithSearch(deps.db)) {
    try {
      await actForUser(deps, userId, report);
      // Older rows are not alerts, but they belong on /jobs without waiting for the next job sync.
      if (report.added > 0) await runMatchingForUser(deps.db, userId, now);
    } catch (err) {
      deps.log.error({ err, userId }, "job list matching failed");
    }
  }
}
