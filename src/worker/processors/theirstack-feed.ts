/**
 * One poll of TheirStack: ask only for what was discovered since the last read, store it, then match, alert and (opt-in)
 * queue. Every returned job costs a credit, so a month's cap is taken before each request and the rest given back.
 */
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { getJobCriteria, listUsersWithSearch, runMatchingForUser } from "@/db/jobs";
import { ensureTheirStackState, mergeTheirStackTwins, reserveCredits, saveTheirStackState, settleCredits, storeTheirStackRows } from "@/db/theirstack";
import { buildRequest, jobMeta, parseJob, planQueries } from "@/domain/theirstack";
import type { FetchLike } from "@/lib/ats-fetchers";
import { searchTheirStack } from "@/lib/theirstack-fetch";
import { actForUser, backoffMs, type ActDeps } from "./job-feed";

export interface TheirStackFeedDeps extends ActDeps {
  readonly log: Logger;
  readonly db: Db;
  readonly fetch: FetchLike;
  /** Never logged. */
  readonly key: string;
  readonly monthlyCap: number;
  readonly intervalMs: number;
  readonly random?: () => number;
}

/** Small on purpose: the rest is read at the next poll. The free plan allows at most 25. */
export const PAGE_LIMIT = 10;
const FIRST_LOOK_BACK_MS = 24 * 60 * 60_000;
/** Read a little earlier than last time; ids already paid for are excluded, so nothing is charged twice. */
const OVERLAP_MS = 5 * 60_000;
const REMEMBERED_IDS = 1000;
/** A refused key or an empty account will not fix itself in ten minutes. */
const MIN_WAIT_MS: Readonly<Record<string, number>> = { UNAUTHORIZED: 6 * 60 * 60_000, OUT_OF_CREDITS: 24 * 60 * 60_000, BAD_REQUEST: 6 * 60 * 60_000 };

export interface TheirStackFeedReport {
  outcome: "updated" | "no_search" | "cap_reached" | "backing_off" | "failed";
  returned: number;
  added: number;
  alerts: number;
  autoQueued: number;
  firstHour: number;
  digests: number;
}

export async function runTheirStackFeed(deps: TheirStackFeedDeps): Promise<TheirStackFeedReport> {
  const report: TheirStackFeedReport = { outcome: "updated", returned: 0, added: 0, alerts: 0, autoQueued: 0, firstHour: 0, digests: 0 };
  const now = deps.now();
  const state = await ensureTheirStackState(deps.db);
  if (state.backoffUntil && state.backoffUntil > now) return { ...report, outcome: "backing_off" };

  const users = await listUsersWithSearch(deps.db);
  const queries = planQueries(await Promise.all(users.map((id) => getJobCriteria(deps.db, id))));
  if (queries.length === 0) return { ...report, outcome: "no_search" };

  const cursors = { ...state.cursors };
  let seen = [...state.recentIds];

  const fail = async (code: string, retryAfterMs: number | null) => {
    const failures = state.failures + 1;
    const wait = Math.max(backoffMs(failures, deps.intervalMs, retryAfterMs, (deps.random ?? Math.random)()), MIN_WAIT_MS[code] ?? 0);
    await saveTheirStackState(deps.db, { errorCode: code, failures, backoffUntil: new Date(now.getTime() + wait) });
    deps.log.warn({ code, failures }, "theirstack not read");
    report.outcome = "failed";
  };

  for (const query of queries) {
    const reserved = await reserveCredits(deps.db, now, PAGE_LIMIT, deps.monthlyCap);
    if (reserved === 0) {
      report.outcome = "cap_reached";
      break;
    }
    const stored = Date.parse(cursors[query.kind] ?? "");
    const since = new Date(Number.isNaN(stored) ? now.getTime() - FIRST_LOOK_BACK_MS : stored);
    const answer = await searchTheirStack({ fetch: deps.fetch, key: deps.key, now, body: buildRequest(query, { since, excludeIds: seen, limit: reserved }) });
    if (answer.kind === "error") {
      if (!answer.mayHaveCharged) await settleCredits(deps.db, now, reserved);
      await fail(answer.code, answer.retryAfterMs);
      break;
    }
    await settleCredits(deps.db, now, reserved - answer.items.length);
    report.returned += answer.items.length;

    const metas = answer.items.map(jobMeta);
    seen = [...new Set([...seen, ...metas.flatMap((m) => (m.id === null ? [] : [m.id]))])].slice(-REMEMBERED_IDS);
    // A full page may have more behind it: continue from its newest row. Otherwise everything up to now was read.
    const newest = Math.max(0, ...metas.map((m) => m.discoveredAt?.getTime() ?? 0));
    cursors[query.kind] = new Date(answer.items.length >= reserved && newest > 0 ? newest : now.getTime() - OVERLAP_MS).toISOString();
    try {
      report.added += await storeTheirStackRows(deps.db, answer.items.flatMap((i) => parseJob(i) ?? []), now);
    } catch (err) {
      // Paid for and not kept: wait rather than buy the same page again at once.
      deps.log.error({ errName: err instanceof Error ? err.name : "unknown" }, "theirstack rows not stored");
      await fail("STORE_FAILED", null);
      break;
    }
    await saveTheirStackState(deps.db, { cursors, recentIds: seen, failures: 0, backoffUntil: null, errorCode: null, lastSuccessAt: now });
  }

  if (report.returned > 0) {
    await mergeTheirStackTwins(deps.db, now);
    for (const userId of users) {
      try {
        await actForUser(deps, userId, report);
        if (report.added > 0) await runMatchingForUser(deps.db, userId, now);
      } catch (err) {
        deps.log.error({ err, userId }, "theirstack matching failed");
      }
    }
  }
  deps.log.info(report, "theirstack feed finished");
  return report;
}
