/** Data access for first-hour mode. Scoped by user. EEO answers are never read. */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { candidateProfiles, jobMatches, jobPostings, userSettings } from "@/db/schema";
import { applicationPreferencesSchema, commonAnswersSchema } from "@/db/types";
import { FIRST_HOUR_DEFAULTS, firstHourSettingsSchema, saysUsCitizen, type FirstHourSettings, type FirstHourUser } from "@/domain/first-hour";
import { jobSignalsSchema } from "@/domain/job-signals";

export async function getFirstHourSettings(db: Db, userId: string): Promise<FirstHourSettings> {
  const [row] = await db
    .select({ enabled: userSettings.firstHourMode, minFit: userSettings.firstHourMinFit, maxPerDay: userSettings.firstHourMaxPerDay })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return row ?? { ...FIRST_HOUR_DEFAULTS };
}

/** Throws ZodError when invalid. */
export async function saveFirstHourSettings(db: Db, userId: string, raw: unknown): Promise<FirstHourSettings> {
  const s = firstHourSettingsSchema.parse(raw);
  const set = { firstHourMode: s.enabled, firstHourMinFit: s.minFit, firstHourMaxPerDay: s.maxPerDay };
  await db.insert(userSettings).values({ userId, ...set }).onConflictDoUpdate({ target: userSettings.userId, set: { ...set, updatedAt: new Date() } });
  return s;
}

export async function getFirstHourUser(db: Db, userId: string): Promise<FirstHourUser> {
  const [row] = await db
    .select({ preferences: candidateProfiles.preferences, common: candidateProfiles.commonAnswers })
    .from(candidateProfiles)
    .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
    .limit(1);
  const prefs = applicationPreferencesSchema.safeParse(row?.preferences);
  const common = commonAnswersSchema.safeParse(row?.common);
  return {
    needsSponsorship:
      (prefs.success && prefs.data.requiresSponsorship === true) ||
      (common.success && (common.data.needsSponsorshipNow === true || common.data.needsSponsorshipFuture === true)),
    usCitizen: prefs.success && saysUsCitizen(prefs.data.workAuthorization),
  };
}

export interface PostingFlags {
  closed: boolean;
  noSponsorship: boolean;
  usCitizenOnly: boolean;
}

/**
 * Closed state and work-eligibility flags per posting. A flag counts when any stored copy of the same link has it: the
 * SimplifyJobs copy of a role carries flags the company board's own posting does not.
 */
export async function getPostingFlags(db: Db, postingIds: readonly string[]): Promise<Map<string, PostingFlags>> {
  if (postingIds.length === 0) return new Map();
  const mine = await db
    .select({ id: jobPostings.id, url: jobPostings.urlNormalized, closedAt: jobPostings.closedAt })
    .from(jobPostings)
    .where(inArray(jobPostings.id, [...postingIds]));
  const copies = await db
    .select({ url: jobPostings.urlNormalized, signals: jobPostings.signals })
    .from(jobPostings)
    .where(inArray(jobPostings.urlNormalized, mine.map((m) => m.url)));
  const signals = copies.flatMap((c) => {
    const s = jobSignalsSchema.safeParse(c.signals);
    return s.success ? [{ url: c.url, ...s.data }] : [];
  });
  return new Map(mine.map((m) => {
    const same = signals.filter((s) => s.url === m.url);
    return [m.id, {
      closed: m.closedAt !== null,
      noSponsorship: same.some((s) => s.noSponsorship),
      usCitizenOnly: same.some((s) => s.usCitizenOnly === true),
    }];
  }));
}

export async function markFirstHourQueued(db: Db, userId: string, applicationId: string, now: Date): Promise<void> {
  await db
    .update(jobMatches)
    .set({ firstHourQueuedAt: now })
    .where(and(eq(jobMatches.userId, userId), eq(jobMatches.applicationId, applicationId)));
}
