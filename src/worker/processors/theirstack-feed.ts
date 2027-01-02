/**
 * One poll of TheirStack: ask only for what was discovered since the last read, store it, then match, alert and (opt-in)
 * queue. Every returned job costs a credit, so the request's size is taken from the day's and month's allowance first and
 * the rest given back.
 *
 * Newest first. A search's cursor moves only when a page comes back short (everything since it is bought); until then the
 * same starting point is asked again without the ids already paid for, so older jobs follow on a day with room and
 * nothing is bought twice. The request's posting-age limit is what finally drops the ones never reached.
 */
import { listVacationers } from "@/db/vacation";
import { getJobSearches } from "@/db/job-searches";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { listUsersWithSearch, runMatchingForUser } from "@/db/jobs";
import { ensureTheirStackState, mergeTheirStackTwins, reserveCredits, saveTheirStackState, settleCredits, storeTheirStackRows } from "@/db/theirstack";
import { buildRequest, jobId, parseJob, planQueries, searchShare, usageDay } from "@/domain/theirstack";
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
  /** Jobs bought per UTC day. */
  readonly dailyCap: number;
  readonly intervalMs: number;
  readonly random?: () => number;
}

/** Small on purpose: the rest is read at the next poll. The free plan allows at most 25. */
export const PAGE_LIMIT = 10;
const FIRST_LOOK_BACK_MS = 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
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
  // Searches cost credits: nobody's who is on vacation.
  const away = await listVacationers(deps.db, now);
  const queries = planQueries((await Promise.all(users.filter((id) => !away.has(id)).map((id) => getJobSearches(deps.db, id)))).flat());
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

  // A starting point is saved before anything is asked: a first read that is cut short (a cap, an error, a full page)
  // must not slide forward with the clock.
  for (const query of queries) {
    if (Number.isNaN(Date.parse(cursors[query.kind] ?? ""))) cursors[query.kind] = new Date(now.getTime() - FIRST_LOOK_BACK_MS).toISOString();
  }
  await saveTheirStackState(deps.db, { cursors });

  // The searches take turns going first, a day each, so an odd credit does not always land on the same one.
  const turn = Math.floor(Date.parse(usageDay(now)) / DAY_MS) % queries.length;
  const caps = { monthly: deps.monthlyCap, daily: deps.dailyCap };
  let asked = 0;
  for (const query of [...queries.slice(turn), ...queries.slice(0, turn)]) {
    const share = { kind: query.kind, limit: searchShare(deps.dailyCap, queries.length, now) };
    const reserved = await reserveCredits(deps.db, now, PAGE_LIMIT, caps, share);
    // This one has had its share; the other may not have.
    if (reserved === 0) continue;
    asked += 1;
    const since = new Date(Date.parse(cursors[query.kind] ?? ""));
    const answer = await searchTheirStack({ fetch: deps.fetch, key: deps.key, now, body: buildRequest(query, { since, excludeIds: seen, limit: reserved }) });
    if (answer.kind === "error") {
      if (!answer.mayHaveCharged) await settleCredits(deps.db, now, reserved, query.kind);
      await fail(answer.code, answer.retryAfterMs);
      break;
    }
    await settleCredits(deps.db, now, reserved - answer.items.length, query.kind);
    report.returned += answer.items.length;

    const ids = answer.items.map(jobId);
    seen = [...new Set([...seen, ...ids.flatMap((id) => (id === null ? [] : [id]))])].slice(-REMEMBERED_IDS);
    // A full page may have older jobs behind it, so the cursor stays. A row without an id could not be excluded next
    // time, so then it moves on all the same rather than buy that row again.
    if (answer.items.length < reserved || ids.includes(null)) cursors[query.kind] = new Date(now.getTime() - OVERLAP_MS).toISOString();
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

  if (asked === 0) report.outcome = "cap_reached";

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
