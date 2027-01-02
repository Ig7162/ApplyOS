/**
 * The overnight scheduler, run every few minutes. Inside a user's window it releases held applications (and, if asked,
 * queues top fresh matches) up to the nightly limit; after the window it writes the morning summary. It only releases:
 * run capacity, the daily cap and the submit gate apply to every released run unchanged.
 */
import { listVacationers } from "@/db/vacation";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { matchFreshPostings, topMatchIds } from "@/db/feed";
import { queueJobMatches } from "@/db/jobs";
import { heldForReadiness } from "@/db/site-readiness";
import {
  countInFlight,
  ensureNight,
  getOvernightSettings,
  listHeld,
  listOpenNights,
  listOvernightUsers,
  markReleased,
  nightReport,
  reserveNightSlot,
  returnNightSlot,
  summaryEmailAddress,
  writeSummary,
} from "@/db/overnight";
import { nightOf, summaryText, type NightReport, type OvernightSettings } from "@/domain/overnight";
import { overnightMessage } from "@/domain/push-messages";
import type { SendPush } from "@/lib/push";
import type { Mailer } from "@/worker/mail/mailer";

export interface OvernightDeps {
  readonly db: Db;
  readonly log: Logger;
  readonly now: () => Date;
  /** Enqueue the run job, or wake it if it is sleeping on the hold. */
  readonly enqueueRun: (applicationId: string, attempt: number) => Promise<void>;
  /** The server's run limits; the user's "parallel runs" never goes above either. */
  readonly maxActiveRuns: number;
  readonly maxRunners: number;
  readonly mailer: Mailer | null;
  readonly mailFrom: string;
  readonly push?: SendPush;
}

/** How long after the window the summary waits for runs still in progress. */
export const SUMMARY_GRACE_MS = 20 * 60_000;

async function enqueue(deps: OvernightDeps, applicationId: string, attempt: number) {
  try {
    await deps.enqueueRun(applicationId, attempt);
  } catch (err) {
    deps.log.warn({ errName: err instanceof Error ? err.name : "unknown", applicationId }, "overnight enqueue failed; reaper will retry");
  }
}

/** Releases up to the free places for one user. Returns how many. */
async function releaseForUser(deps: OvernightDeps, userId: string, s: OvernightSettings, night: string): Promise<number> {
  await ensureNight(deps.db, userId, night);
  const parallel = Math.min(s.parallel, deps.maxActiveRuns, deps.maxRunners);
  // Jobs that are not ready stay held: they take no night slot and no parallel place. A failed check holds nothing.
  const notReady = await heldForReadiness(deps.db, userId, { now: deps.now() }).catch(() => new Map<string, string>());
  let free = parallel - (await countInFlight(deps.db, userId, night, [...notReady.keys()]));
  if (free <= 0) return 0;
  let released = 0;

  const due = (await listHeld(deps.db, userId, night, free + notReady.size)).filter((a) => !notReady.has(a.applicationId));
  for (const app of due.slice(0, free)) {
    if (!(await reserveNightSlot(deps.db, userId, night, s.maxPerNight))) return released;
    if (!(await markReleased(deps.db, userId, app.applicationId, night))) {
      await returnNightSlot(deps.db, userId, night);
      continue;
    }
    await enqueue(deps, app.applicationId, app.attemptCount);
    released += 1;
    free -= 1;
  }
  if (free <= 0 || s.source !== "queued_and_matches") return released;

  const matches = await matchFreshPostings(deps.db, userId, deps.now());
  for (const matchId of topMatchIds(matches, s.fitThreshold)) {
    if (free <= 0) break;
    if (!(await reserveNightSlot(deps.db, userId, night, s.maxPerNight))) break;
    // The ordinary queue path: daily cap, duplicates, refused sites.
    const result = await queueJobMatches(deps.db, userId, [matchId], deps.now(), { skipNotReady: true, companyCap: true });
    const [app] = result.queued;
    if (!app || !(await markReleased(deps.db, userId, app.applicationId, night))) {
      await returnNightSlot(deps.db, userId, night);
      if (result.capped > 0 || result.noProfile) break;
      continue;
    }
    await enqueue(deps, app.applicationId, app.attemptCount);
    released += 1;
    free -= 1;
  }
  return released;
}

export function summaryMail(to: string, from: string, night: string, userId: string, counts: NightReport) {
  return {
    from: { name: "ApplyOS", address: from },
    replyTo: from,
    to,
    subject: summaryText(counts),
    text: `${summaryText(counts)}\n\nOpen ApplyOS and go to Review to finish what is waiting.`,
    messageId: `<overnight-${night}-${userId}@applyos>`,
  };
}

async function summarize(deps: OvernightDeps, userId: string, night: string, released: number): Promise<boolean> {
  const now = deps.now();
  const s = await getOvernightSettings(deps.db, userId);
  if (s.enabled && nightOf(s, now) === night) return false;
  const counts = await nightReport(deps.db, userId, night);
  if (counts.running > 0) {
    // First time seen closed: wait for runs still going, but not for ever (a later night's tick also ends the wait).
    const closedRecently = s.enabled && nightOf(s, new Date(now.getTime() - SUMMARY_GRACE_MS)) === night;
    if (closedRecently) return false;
  }
  const worthSaying = released > 0;
  if (!(await writeSummary(deps.db, userId, night, counts, worthSaying, now)) || !worthSaying) return false;
  // The window is over (or the mode is off), so quiet hours no longer hold this back.
  await deps.push?.(userId, overnightMessage(counts));
  const to = deps.mailer ? await summaryEmailAddress(deps.db, userId) : null;
  if (deps.mailer && to) {
    try {
      await deps.mailer.send(summaryMail(to, deps.mailFrom, night, userId, counts));
    } catch (err) {
      // The error object can hold the recipient address: log its name only.
      deps.log.warn({ errName: err instanceof Error ? err.name : "unknown" }, "overnight summary email not sent");
    }
  }
  return true;
}

/** One tick. Safe to run again at any time. Logs counts only. */
export async function runOvernight(deps: OvernightDeps): Promise<{ released: number; summaries: number }> {
  const report = { released: 0, summaries: 0 };
  const away = await listVacationers(deps.db, deps.now());
  for (const userId of (await listOvernightUsers(deps.db)).filter((id) => !away.has(id))) {
    try {
      const s = await getOvernightSettings(deps.db, userId);
      const night = nightOf(s, deps.now());
      if (night) report.released += await releaseForUser(deps, userId, s, night);
    } catch (err) {
      deps.log.error({ errName: err instanceof Error ? err.name : "unknown", userId }, "overnight release failed");
    }
  }
  for (const n of await listOpenNights(deps.db)) {
    try {
      if (await summarize(deps, n.userId, n.night, n.released)) report.summaries += 1;
    } catch (err) {
      deps.log.error({ errName: err instanceof Error ? err.name : "unknown", userId: n.userId }, "overnight summary failed");
    }
  }
  if (report.released > 0 || report.summaries > 0) deps.log.info(report, "overnight tick");
  return report;
}
