import { createHash } from "node:crypto";
import { getVacation } from "@/db/vacation";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import {
  autoQueueMatches,
  claimDigest,
  createAlerts,
  deleteOldNotifications,
  listFeedSources,
  listWatchingUsers,
  matchFreshPostings,
  recordPoll,
  releaseDigest,
  touchOpenPostings,
  type Digest,
  type FeedSource,
} from "@/db/feed";
import { closeUnseenPostings, listUsersWithSearch, upsertPostings } from "@/db/jobs";
import { ensureWatchlistSeeded, suggestCompanies } from "@/db/watchlist";
import { extractBoards } from "@/domain/feed-discovery";
import type { CounterStore } from "@/lib/first-hour-cap";
import { jobAlertMessage } from "@/domain/push-messages";
import type { SendPush } from "@/lib/push";
import type { WatchAts } from "@/domain/watch-url";
import type { SeedCompany } from "@/domain/watchlist-seed";
import type { FetchLike, FetcherDeps } from "@/lib/ats-fetchers";
import { pollBoard, type BoardPoll } from "@/lib/feed-fetch";
import { fetchSimplifyList } from "@/lib/simplify-fetch";
import type { Mailer } from "@/worker/mail/mailer";
import { queueFirstHour } from "./first-hour";

export interface JobFeedDeps {
  readonly db: Db;
  readonly log: Logger;
  readonly fetcher: FetcherDeps;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  /** 0..1, for jitter. */
  readonly random: () => number;
  readonly intervalMs: number;
  readonly jitterMs: number;
  readonly requestBudget: number;
  readonly alertScore: number;
  readonly autoQueueScore: number;
  readonly enqueueRun: (applicationId: string, attempt: number) => Promise<void>;
  /** Null when no mail server is configured. */
  readonly mailer: Mailer | null;
  readonly mailFrom: string;
  readonly seed?: readonly SeedCompany[];
  /** Web Push for new alerts. Absent = none. Never throws. */
  readonly push?: SendPush;
  /** Counts first-hour mode's daily limit (Redis). Absent = first-hour mode queues nothing. */
  readonly counter?: CounterStore;
}

export const HOST_CONCURRENCY = 2;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;
const MISSING_BOARD_BACKOFF_MS = 24 * 60 * 60_000;

/** Exponential in the poll interval, capped, with up to 20% jitter; a longer Retry-After wins. */
export function backoffMs(failures: number, intervalMs: number, retryAfterMs: number | null, random: number): number {
  const exponential = Math.min(MAX_BACKOFF_MS, intervalMs * 2 ** Math.min(failures - 1, 10));
  return Math.max(Math.round(exponential * (1 + 0.2 * random)), retryAfterMs ?? 0);
}

export interface JobFeedReport {
  polled: number;
  unchanged: number;
  failed: number;
  requests: number;
  alerts: number;
  autoQueued: number;
  firstHour: number;
  digests: number;
}

async function applyPoll(deps: JobFeedDeps, source: FeedSource, poll: BoardPoll, report: JobFeedReport): Promise<void> {
  const now = deps.now();
  if (poll.kind === "ok") {
    await upsertPostings(deps.db, source.id, poll.postings, now);
    if (poll.complete) await closeUnseenPostings(deps.db, source.id, now);
    // Validators are stored only after the postings are, so a failed write is read again in full.
    await recordPoll(deps.db, source, { status: "OK", etag: poll.etag, lastModified: poll.lastModified, failures: 0, backoffUntil: null }, now);
    report.polled += 1;
    return;
  }
  if (poll.kind === "not_modified") {
    await touchOpenPostings(deps.db, source.id, now);
    await recordPoll(deps.db, source, { status: "OK", etag: source.etag, lastModified: source.lastModified, failures: 0, backoffUntil: null }, now);
    report.unchanged += 1;
    return;
  }
  const failures = source.failures + 1;
  const wait = poll.code === "NOT_FOUND" ? MISSING_BOARD_BACKOFF_MS : backoffMs(failures, deps.intervalMs, poll.retryAfterMs, deps.random());
  await recordPoll(deps.db, source, { status: poll.code, etag: source.etag, lastModified: source.lastModified, failures, backoffUntil: new Date(now.getTime() + wait) }, now);
  report.failed += 1;
}

/** Each ATS is one host: at most HOST_CONCURRENCY requests to it at a time, and one budget shared by all. */
async function pollBoards(deps: JobFeedDeps, sources: readonly FeedSource[], report: JobFeedReport): Promise<void> {
  const queues = new Map<WatchAts, FeedSource[]>();
  for (const s of sources) queues.set(s.ats, [...(queues.get(s.ats) ?? []), s]);
  let remaining = deps.requestBudget;

  const drain = async (ats: WatchAts, queue: FeedSource[]) => {
    // Lever may need a second request (EU host), so it reserves two.
    const cost = ats === "LEVER" ? 2 : 1;
    while (queue.length > 0 && remaining >= cost) {
      const source = queue.shift();
      if (!source) return;
      remaining -= cost;
      await deps.sleep(Math.floor(deps.random() * deps.jitterMs));
      try {
        const poll = await pollBoard(source.ats, source.token, { etag: source.etag, lastModified: source.lastModified }, deps.fetcher);
        remaining += cost - poll.requests;
        report.requests += poll.requests;
        await applyPoll(deps, source, poll, report);
        // The host asked us to slow down: leave the rest of its boards for the next poll.
        if (poll.kind === "error" && poll.status === 429) queue.length = 0;
      } catch (err) {
        deps.log.error({ err, sourceId: source.id }, "feed poll crashed");
        report.failed += 1;
      }
    }
  };
  await Promise.all([...queues].flatMap(([ats, queue]) => Array.from({ length: HOST_CONCURRENCY }, () => drain(ats, queue))));
}

const oneLine = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim();

/** Job title, company and link only. Nothing about the user. */
export function digestMail(digest: Digest, from: string) {
  const n = digest.items.length;
  const id = createHash("sha256").update(digest.items.map((i) => i.id).sort().join()).digest("hex").slice(0, 32);
  return {
    from: { name: "ApplyOS", address: from },
    replyTo: from,
    to: digest.to,
    subject: `${n} new job ${n === 1 ? "match" : "matches"}`,
    text: digest.items.map((i) => `${oneLine(i.title)} at ${oneLine(i.company)}\n${i.url}`).join("\n\n"),
    messageId: `<feed-${id}@applyos>`,
  };
}

export type ActDeps = Pick<JobFeedDeps, "db" | "log" | "now" | "alertScore" | "autoQueueScore" | "enqueueRun" | "mailer" | "mailFrom" | "push" | "counter">;

/** Match, alert, first-hour (opt-in), auto-queue (opt-in) and digest (opt-in) for one user. Shared with the SimplifyJobs list poll. */
export async function actForUser(deps: ActDeps, userId: string, report: Pick<JobFeedReport, "alerts" | "autoQueued" | "firstHour" | "digests">): Promise<void> {
  const matches = await matchFreshPostings(deps.db, userId, deps.now());
  // On vacation the list stays current, and nothing is sent or queued.
  if ((await getVacation(deps.db, userId, deps.now())).on) return;
  const alerts = await createAlerts(deps.db, userId, matches, deps.alertScore);
  report.alerts += alerts.length;
  // One notification per poll, however many are new.
  if (alerts.length > 0) await deps.push?.(userId, jobAlertMessage(alerts));

  // Before auto-queue, so a job that qualifies for both gets the fast lane.
  try {
    report.firstHour += await queueFirstHour(deps, userId, matches);
  } catch (err) {
    deps.log.error({ err, userId }, "first-hour queue failed");
  }

  for (const q of await autoQueueMatches(deps.db, userId, matches, deps.autoQueueScore, deps.now())) {
    report.autoQueued += 1;
    try {
      await deps.enqueueRun(q.applicationId, q.attemptCount);
    } catch (err) {
      deps.log.warn({ err, applicationId: q.applicationId }, "enqueue failed; reaper will retry");
    }
  }

  if (!deps.mailer) return;
  const digest = await claimDigest(deps.db, userId, deps.now());
  if (!digest) return;
  try {
    await deps.mailer.send(digestMail(digest, deps.mailFrom));
    report.digests += 1;
  } catch (err) {
    await releaseDigest(deps.db, userId, digest.items.map((i) => i.id));
    // The error object can hold the recipient address: log its name only.
    deps.log.warn({ errName: err instanceof Error ? err.name : "unknown" }, "job digest not sent");
  }
}

/** One poll cycle. Safe to run again at any time. Logs counts only. */
export async function runJobFeed(deps: JobFeedDeps): Promise<JobFeedReport> {
  const report: JobFeedReport = { polled: 0, unchanged: 0, failed: 0, requests: 0, alerts: 0, autoQueued: 0, firstHour: 0, digests: 0 };
  for (const userId of await listUsersWithSearch(deps.db)) await ensureWatchlistSeeded(deps.db, userId, deps.now(), deps.seed);
  await pollBoards(deps, await listFeedSources(deps.db, deps.now()), report);
  for (const userId of await listWatchingUsers(deps.db)) {
    try {
      await actForUser(deps, userId, report);
    } catch (err) {
      deps.log.error({ err, userId }, "job feed matching failed");
    }
  }
  await deleteOldNotifications(deps.db, deps.now());
  deps.log.info(report, "job feed finished");
  return report;
}

/** Suggests the boards a community list of new-grad roles links to. */
export async function runFeedDiscovery(deps: { db: Db; log: Logger; fetch: FetchLike; token?: string }): Promise<number> {
  const res = await fetchSimplifyList({ fetch: deps.fetch, now: new Date(), token: deps.token });
  if (res.kind !== "ok") throw new Error(`discovery list not read: ${res.kind === "error" ? res.code : res.kind}`);
  const { text } = res;
  const boards = extractBoards(text);
  let suggested = 0;
  for (const userId of await listWatchingUsers(deps.db)) suggested += await suggestCompanies(deps.db, userId, boards);
  deps.log.info({ boards: boards.length, suggested }, "feed discovery finished");
  return suggested;
}
