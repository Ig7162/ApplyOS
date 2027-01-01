/** Reads and marks for Today (domain/today.ts). Every function takes the `userId` of verifySession(). Counts only. */
import { and, count, eq, gt, gte, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getOvernightSettings } from "@/db/overnight-settings";
import { applications, candidateProfiles, jobMatches, jobPostings, jobSearches, pushSubscriptions, runReports, userSettings } from "@/db/schema";
import { startOfDay, visitWindow, type DoneToday, type FirstWeekFacts, type VisitMarks } from "@/domain/today";

export async function getTodayMarks(db: Db, userId: string): Promise<VisitMarks & { checklistDoneAt: Date | null }> {
  const [row] = await db
    .select({ seenAt: userSettings.todaySeenAt, sinceAt: userSettings.todaySinceAt, checklistDoneAt: userSettings.checklistDoneAt })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return row ?? { seenAt: null, sinceAt: null, checklistDoneAt: null };
}

export async function markVisit(db: Db, userId: string, now = new Date()): Promise<void> {
  const { next } = visitWindow(await getTodayMarks(db, userId), now);
  const values = { todaySeenAt: next.seenAt, todaySinceAt: next.sinceAt };
  await db.insert(userSettings).values({ userId, ...values }).onConflictDoUpdate({ target: userSettings.userId, set: values });
}

export async function closeChecklist(db: Db, userId: string, now = new Date()): Promise<void> {
  const values = { checklistDoneAt: now };
  await db.insert(userSettings).values({ userId, ...values }).onConflictDoUpdate({ target: userSettings.userId, set: values });
}

export async function countNewMatches(db: Db, userId: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(jobMatches)
    .innerJoin(jobPostings, eq(jobPostings.id, jobMatches.postingId))
    .where(and(eq(jobMatches.userId, userId), eq(jobMatches.status, "NEW"), gt(jobMatches.createdAt, since), isNull(jobPostings.closedAt)));
  return row?.n ?? 0;
}

/** "Today" is the day in the user's own time zone (the one set for overnight runs). */
export async function getDoneToday(db: Db, userId: string, now = new Date()): Promise<DoneToday> {
  const start = startOfDay(now, (await getOvernightSettings(db, userId)).timeZone);
  const [[apps], [reports]] = await Promise.all([
    db
      .select({
        submitted: sql<number>`count(*) filter (where ${and(eq(applications.status, "SUBMITTED"), gte(applications.submittedAt, start))})`.mapWith(Number),
        added: sql<number>`count(*) filter (where ${gte(applications.createdAt, start)})`.mapWith(Number),
      })
      .from(applications)
      .where(eq(applications.userId, userId)),
    db
      .select({ filled: sql<number>`count(distinct ${runReports.applicationId})`.mapWith(Number) })
      .from(runReports)
      .where(and(eq(runReports.userId, userId), gte(runReports.createdAt, start), sql`coalesce((${runReports.counts}->>'filled')::int, 0) + coalesce((${runReports.counts}->>'ai')::int, 0) > 0`)),
  ]);
  return { submitted: apps?.submitted ?? 0, filled: reports?.filled ?? 0, added: apps?.added ?? 0 };
}

export async function hasApplications(db: Db, userId: string): Promise<boolean> {
  return (await db.select({ id: applications.id }).from(applications).where(eq(applications.userId, userId)).limit(1)).length > 0;
}

/** `push`: whether this server can send phone alerts at all. */
export async function getFirstWeekFacts(db: Db, userId: string, { push }: { push: boolean }): Promise<FirstWeekFacts> {
  const [[profile], search, queued, reviewed, devices] = await Promise.all([
    db
      .select({
        resume: sql<boolean>`${candidateProfiles.baseResumeKey} is not null`,
        basics: sql<boolean>`coalesce(${candidateProfiles.resumeData}->'basics'->>'fullName', '') <> '' and coalesce(${candidateProfiles.resumeData}->'basics'->>'email', '') <> '' and coalesce(${candidateProfiles.resumeData}->'basics'->>'phone', '') <> ''`,
      })
      .from(candidateProfiles)
      .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
      .limit(1),
    db.select({ id: jobSearches.id }).from(jobSearches).where(eq(jobSearches.userId, userId)).limit(1),
    hasApplications(db, userId),
    db
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.userId, userId), or(eq(applications.status, "SUBMITTED"), isNotNull(applications.approvedAt))))
      .limit(1),
    db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)).limit(1),
  ]);
  return {
    resume: profile?.resume === true,
    basics: profile?.basics === true,
    search: search.length > 0,
    queued,
    reviewed: reviewed.length > 0,
    alerts: push ? devices.length > 0 : null,
  };
}
