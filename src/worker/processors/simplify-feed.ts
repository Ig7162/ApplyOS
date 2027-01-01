/** One poll of the SimplifyJobs new-grad list: store it, then match, alert and (opt-in) queue at once. */
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { listUsersWithSearch, runMatchingForUser } from "@/db/jobs";
import { mergeTheirStackTwins } from "@/db/theirstack";
import { countListed, ensureSimplifySource, LIST_SOURCES, mergeListTwins, recordSimplifyFailure, recordSimplifyUnchanged, storeSimplifyList } from "@/db/simplify-feed";
import { parseSimplifyList } from "@/domain/simplify-feed";
import type { FetchLike } from "@/lib/ats-fetchers";
import { fetchSimplifyList } from "@/lib/simplify-fetch";
import { actForUser, backoffMs, type ActDeps } from "./job-feed";

export interface SimplifyFeedDeps extends ActDeps {
  readonly log: Logger;
  readonly db: Db;
  readonly fetch: FetchLike;
  readonly token?: string;
  readonly intervalMs: number;
  readonly random?: () => number;
}

/** A reading with far fewer roles than are open now is a broken page, not that many roles closing. */
const MIN_KEPT_SHARE = 0.3;
const GUARD_ABOVE = 20;

export interface SimplifyFeedReport {
  outcome: "updated" | "unchanged" | "backing_off" | "failed";
  rows: number;
  added: number;
  closed: number;
  alerts: number;
  autoQueued: number;
  firstHour: number;
  digests: number;
}

export async function runSimplifyFeed(deps: SimplifyFeedDeps): Promise<SimplifyFeedReport> {
  const report: SimplifyFeedReport = { outcome: "unchanged", rows: 0, added: 0, closed: 0, alerts: 0, autoQueued: 0, firstHour: 0, digests: 0 };
  const now = deps.now();
  const source = await ensureSimplifySource(deps.db);
  if (source.backoffUntil && source.backoffUntil > now) return { ...report, outcome: "backing_off" };

  const fail = async (code: string, retryAfterMs: number | null) => {
    const failures = source.failures + 1;
    const wait = backoffMs(failures, deps.intervalMs, retryAfterMs, (deps.random ?? Math.random)());
    await recordSimplifyFailure(deps.db, source.id, code, failures, new Date(now.getTime() + wait), now);
    deps.log.warn({ code, failures }, "simplify list not read");
    return { ...report, outcome: "failed" as const };
  };

  const res = await fetchSimplifyList({ fetch: deps.fetch, now, etag: source.etag, token: deps.token });
  if (res.kind === "error") return fail(res.code, res.retryAfterMs);
  if (res.kind === "not_modified") {
    await recordSimplifyUnchanged(deps.db, source.id, now);
  } else {
    const list = parseSimplifyList(res.text, now);
    const open = await countListed(deps.db);
    if (list.rows.length === 0 || (open > GUARD_ABOVE && list.rows.length < open * MIN_KEPT_SHARE)) return fail("BAD_RESPONSE", null);
    const stored = await storeSimplifyList(deps.db, source, list.rows, res.etag, now);
    Object.assign(report, stored, { outcome: "updated", rows: list.rows.length });
  }
  await mergeListTwins(deps.db, source.id, LIST_SOURCES, now);
  // A role TheirStack reported first is this list's or a company board's now.
  await mergeTheirStackTwins(deps.db, now);

  for (const userId of await listUsersWithSearch(deps.db)) {
    try {
      await actForUser(deps, userId, report);
      // Older rows are not alerts, but they belong on /jobs without waiting for the next job sync.
      if (report.added > 0) await runMatchingForUser(deps.db, userId, now);
    } catch (err) {
      deps.log.error({ err, userId }, "simplify matching failed");
    }
  }
  deps.log.info(report, "simplify feed finished");
  return report;
}
