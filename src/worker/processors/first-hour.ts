/**
 * First-hour mode (opt-in): a strong match posted within the last hour is queued at once through the ordinary queue
 * path (daily run cap, duplicates, refused sites) in the fast lane. Nothing here submits. Inside the overnight window
 * it is held for that mode instead, so the night's limits, parking and morning stack apply.
 */
import type { FreshMatch } from "@/db/feed";
import { getFirstHourSettings, getFirstHourUser, getPostingFlags, markFirstHourQueued } from "@/db/first-hour";
import { queueJobMatches } from "@/db/jobs";
import { getOvernightSettings } from "@/db/overnight-settings";
import { firstHourSkip } from "@/domain/first-hour";
import { nightOf } from "@/domain/overnight";
import { firstHourMessage } from "@/domain/push-messages";
import { reserveFirstHourSlot, returnFirstHourSlot } from "@/lib/first-hour-cap";
import type { ActDeps } from "./job-feed";

/** Returns how many runs were queued. */
export async function queueFirstHour(deps: ActDeps, userId: string, matches: readonly FreshMatch[]): Promise<number> {
  const { counter, db } = deps;
  if (!counter || matches.length === 0) return 0;
  const settings = await getFirstHourSettings(db, userId);
  if (!settings.enabled) return 0;
  const now = deps.now();
  const user = await getFirstHourUser(db, userId);
  const flags = await getPostingFlags(db, matches.map((m) => m.postingId));
  const eligible = matches
    .filter((m) => {
      const f = flags.get(m.postingId);
      return f !== undefined && firstHourSkip({ ...m, ...f }, settings, user, now) === null;
    })
    .sort((a, b) => b.fit - a.fit || b.freshness.at.getTime() - a.freshness.at.getTime());
  if (eligible.length === 0) return 0;

  const overnight = await getOvernightSettings(db, userId);
  const night = overnight.enabled && nightOf(overnight, now) !== null;
  let queued = 0;
  for (const match of eligible) {
    if (!(await reserveFirstHourSlot(counter, userId, settings.maxPerDay, now))) break;
    const result = await queueJobMatches(db, userId, [match.matchId], now, { fastLane: !night, overnightHold: night, openOnly: true, skipNotReady: true, companyCap: true });
    const [app] = result.queued;
    if (!app) {
      await returnFirstHourSlot(counter, userId, now);
      if (result.capped > 0 || result.noProfile) break;
      continue;
    }
    await markFirstHourQueued(db, userId, app.applicationId, now);
    queued += 1;
    // A held run gets no job here: the overnight scheduler releases it within its own limits.
    if (!night) {
      try {
        await deps.enqueueRun(app.applicationId, app.attemptCount);
      } catch (err) {
        deps.log.warn({ err, applicationId: app.applicationId }, "enqueue failed; reaper will retry");
      }
    }
    await deps.push?.(userId, firstHourMessage({ applicationId: app.applicationId, company: match.company, role: match.title }, !night));
  }
  return queued;
}
