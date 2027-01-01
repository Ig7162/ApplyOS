/**
 * Overnight batch mode: holding applications for tonight, releasing them inside the window and the morning summary.
 * Every query is scoped by the user. Nothing here starts a browser or submits; it only decides when a queued run may
 * be claimed, and the run then meets capacity, the daily cap and the submit gate like any other.
 */
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, like, lt, ne, or, sql, notInArray } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { retryApplication } from "@/db/applications";
import { getOvernightSettings } from "@/db/overnight-settings";
import { listPrepared, type PreparedItem } from "@/db/prepared";
import { getReviewQueue, type ReviewItem } from "@/db/review-queue";
import { withRunSlot } from "@/db/run-quota";
import { applicationEvents, applications, notifications, overnightRuns, preparedApplications, userSettings, users, type ApplicationStatus } from "@/db/schema";
import { preparedEnding } from "@/domain/ending";
import { nightOf, summaryText, type NightCounts, type NightReport } from "@/domain/overnight";
import { RECOVERY_NOTE_START } from "@/domain/recovery";
import { countTurn, waitingEnding } from "@/domain/turn";

export { getOvernightSettings, saveOvernightSettings } from "@/db/overnight-settings";

export type QueueForTonightResult =
  /** Held. Do NOT enqueue a run job: the overnight scheduler does that when it releases it. */
  | { kind: "held"; applicationId: string }
  | { kind: "not_found" }
  | { kind: "overnight_off" }
  /** Running, waiting for the user or submitted. */
  | { kind: "not_queueable" }
  | { kind: "daily_cap"; cap: number };

/**
 * "Queue for tonight" for one of the user's applications: a QUEUED one is held (it already used its daily slot), a
 * FAILED one is retried (taking a slot) and held. For a new one: createApplication inside withRunSlot, then this,
 * without enqueueing. Throws SubmitUnknownError like retryApplication when ApplyOS may already have submitted it.
 */
export async function queueForTonight(db: Db, userId: string, applicationId: string, now = new Date()): Promise<QueueForTonightResult> {
  if (!(await getOvernightSettings(db, userId)).enabled) return { kind: "overnight_off" };
  const owned = and(eq(applications.id, applicationId), eq(applications.userId, userId));
  const [app] = await db.select({ status: applications.status }).from(applications).where(owned).limit(1);
  if (!app) return { kind: "not_found" };
  const hold = async () => {
    const rows = await db
      .update(applications)
      .set({ overnightHold: true, overnightNight: null, fastLane: false })
      .where(and(owned, eq(applications.status, "QUEUED")))
      .returning({ id: applications.id });
    return rows.length > 0;
  };
  if (app.status === "QUEUED") return (await hold()) ? { kind: "held", applicationId } : { kind: "not_queueable" };
  if (app.status !== "FAILED") return { kind: "not_queueable" };
  const slot = await withRunSlot(
    db, userId, now,
    async () => {
      await retryApplication(db, userId, applicationId);
      return hold();
    },
    () => true,
  );
  if (!slot.allowed) return { kind: "daily_cap", cap: slot.cap };
  return slot.value ? { kind: "held", applicationId } : { kind: "not_queueable" };
}

export async function countHeld(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.status, "QUEUED"), eq(applications.overnightHold, true)));
  return row?.n ?? 0;
}

/** Stop holding: these run as ordinary queued applications. Returns what needs a run job. */
export async function releaseAllHeld(db: Db, userId: string) {
  return db
    .update(applications)
    .set({ overnightHold: false, overnightNight: null })
    .where(and(eq(applications.userId, userId), eq(applications.status, "QUEUED"), eq(applications.overnightHold, true)))
    .returning({ applicationId: applications.id, attemptCount: applications.attemptCount });
}

/** The longest a held job sleeps before looking again (the scheduler wakes it early when it releases it). */
export const HOLD_RECHECK_MS = 5 * 60_000;

/** For the run processor's claim: null = may run now, else how long to delay the job. */
export async function overnightHoldDelay(db: Db, userId: string, releasedNight: string | null, now: Date): Promise<number | null> {
  const s = await getOvernightSettings(db, userId);
  const night = s.enabled ? nightOf(s, now) : null;
  return night !== null && night === releasedNight ? null : HOLD_RECHECK_MS;
}

export async function listOvernightUsers(db: Db): Promise<string[]> {
  const rows = await db.select({ userId: userSettings.userId }).from(userSettings).where(eq(userSettings.overnightEnabled, true));
  return rows.map((r) => r.userId);
}

export async function ensureNight(db: Db, userId: string, night: string): Promise<void> {
  await db.insert(overnightRuns).values({ userId, night }).onConflictDoNothing();
}

/** Takes one of the night's places, atomically. False when the limit is reached or the night is already summed up. */
export async function reserveNightSlot(db: Db, userId: string, night: string, max: number): Promise<boolean> {
  const rows = await db
    .update(overnightRuns)
    .set({ released: sql`${overnightRuns.released} + 1` })
    .where(and(eq(overnightRuns.userId, userId), eq(overnightRuns.night, night), lt(overnightRuns.released, max), isNull(overnightRuns.summarizedAt)))
    .returning({ released: overnightRuns.released });
  return rows.length > 0;
}

export async function returnNightSlot(db: Db, userId: string, night: string): Promise<void> {
  await db
    .update(overnightRuns)
    .set({ released: sql`greatest(${overnightRuns.released} - 1, 0)` })
    .where(and(eq(overnightRuns.userId, userId), eq(overnightRuns.night, night)));
}

/** Tonight's released applications that are still queued or running. */
export async function countInFlight(db: Db, userId: string, night: string, except: readonly string[] = []): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.overnightNight, night), inArray(applications.status, ["QUEUED", "RUNNING"]),
      except.length > 0 ? notInArray(applications.id, [...except]) : undefined));
  return row?.n ?? 0;
}

const notReleasedFor = (night: string) => or(isNull(applications.overnightNight), ne(applications.overnightNight, night));

/** Held applications not yet released for this night, oldest first. */
export async function listHeld(db: Db, userId: string, night: string, limit: number) {
  return db
    .select({ applicationId: applications.id, attemptCount: applications.attemptCount })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.status, "QUEUED"), eq(applications.overnightHold, true), notReleasedFor(night)))
    .orderBy(asc(applications.queuedAt), asc(applications.id))
    .limit(limit);
}

/** Holds (if it was not) and releases one QUEUED application for the night. False if it moved on meanwhile. */
export async function markReleased(db: Db, userId: string, applicationId: string, night: string): Promise<boolean> {
  const rows = await db
    .update(applications)
    .set({ overnightHold: true, overnightNight: night })
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId), eq(applications.status, "QUEUED"), notReleasedFor(night)))
    .returning({ id: applications.id });
  return rows.length > 0;
}

export async function listOpenNights(db: Db) {
  return db.select({ userId: overnightRuns.userId, night: overnightRuns.night, released: overnightRuns.released }).from(overnightRuns).where(isNull(overnightRuns.summarizedAt));
}

/** Where the night's applications stand now. */
export async function nightCounts(db: Db, userId: string, night: string): Promise<NightCounts & { running: number }> {
  const rows = await db
    .select({
      status: applications.status, failureCode: applications.failureCode, waiting: applications.humanActionReason,
      parked: preparedApplications.reason,
    })
    .from(applications)
    .leftJoin(preparedApplications, eq(preparedApplications.applicationId, applications.id))
    .where(and(eq(applications.userId, userId), eq(applications.overnightNight, night)));
  const out = { filled: 0, submitted: 0, needsYou: 0, prepared: 0, failed: 0, running: 0 };
  // A login or CAPTCHA wall is not a filled form.
  const isForm = (reason: string | null) => reason === "FINAL_REVIEW" || reason === "UNKNOWN_FIELD";
  for (const r of rows) {
    if (r.status === "SUBMITTED") {
      out.submitted += 1;
      out.filled += 1;
    } else if (r.status === "AWAITING_HUMAN") {
      out.needsYou += 1;
      if (isForm(r.waiting)) out.filled += 1;
    } else if (r.status === "RUNNING") {
      out.running += 1;
    } else if (r.status === "FAILED" && r.failureCode === "PREPARED") {
      out.prepared += 1;
      out.needsYou += 1;
      if (isForm(r.parked)) out.filled += 1;
    } else if (r.status === "FAILED" && r.failureCode === "SUBMIT_UNKNOWN") {
      out.needsYou += 1;
      out.filled += 1;
    } else if (r.status === "FAILED") {
      out.failed += 1;
    }
  }
  return out;
}

/** The same night by what each application still needs, for the wording of the summary. `loaded`: the caller already read both lists. */
export async function nightReport(db: Db, userId: string, night: string, loaded?: { awaiting: readonly ReviewItem[]; prepared: readonly PreparedItem[] }): Promise<NightReport & { running: number }> {
  const counts = await nightCounts(db, userId, night);
  const rows = await db
    .select({ id: applications.id, failureCode: applications.failureCode })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.overnightNight, night)));
  const ofNight = new Set(rows.map((r) => r.id));
  const awaiting = loaded?.awaiting ?? (await getReviewQueue(db, userId)).awaiting;
  const prepared = loaded?.prepared ?? (await listPrepared(db, userId));
  const parked = prepared.filter((p) => ofNight.has(p.id) && !(p.archived && !p.postingClosed)).map((p) => preparedEnding(p).ending);
  const waiting = awaiting.filter((a) => ofNight.has(a.id)).map(waitingEnding);
  return {
    ...counts,
    turn: countTurn([...waiting, ...parked]),
    unfinished: counts.failed + parked.filter((e) => e === "CANT").length,
    unsure: rows.filter((r) => r.failureCode === "SUBMIT_UNKNOWN").length,
  };
}

export interface NightJob {
  id: string;
  company: string;
  role: string;
}

/** The night's jobs whose browser was lost and that started again by themselves, with where each stands now. */
export async function listRestarted(db: Db, userId: string, night: string): Promise<(NightJob & { status: ApplicationStatus; failureCode: string | null; times: number })[]> {
  return db
    .select({
      id: applications.id, company: applications.company, role: applications.role, status: applications.status, failureCode: applications.failureCode,
      times: count(),
    })
    .from(applicationEvents)
    .innerJoin(applications, eq(applicationEvents.applicationId, applications.id))
    .where(and(
      eq(applications.userId, userId), eq(applications.overnightNight, night), eq(applicationEvents.toStatus, "QUEUED"),
      like(applicationEvents.message, `${RECOVERY_NOTE_START}%`),
    ))
    .groupBy(applications.id, applications.company, applications.role, applications.status, applications.failureCode)
    .orderBy(asc(applications.company), asc(applications.id));
}

/** Which of the user's applications ran in this night. */
export async function nightIds(db: Db, userId: string, night: string): Promise<Set<string>> {
  const rows = await db.select({ id: applications.id }).from(applications).where(and(eq(applications.userId, userId), eq(applications.overnightNight, night)));
  return new Set(rows.map((r) => r.id));
}

/**
 * Writes the night's counts and the one notification row. Atomic: only one caller gets true, and only that one may
 * push or email.
 */
export async function writeSummary(db: Db, userId: string, night: string, counts: NightReport, notify: boolean, now: Date): Promise<boolean> {
  const { filled, submitted, needsYou, prepared, failed } = counts;
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(overnightRuns)
      .set({ filled, submitted, needsYou, prepared, failed, summarizedAt: now })
      .where(and(eq(overnightRuns.userId, userId), eq(overnightRuns.night, night), isNull(overnightRuns.summarizedAt)))
      .returning({ night: overnightRuns.night });
    if (rows.length === 0) return false;
    if (notify) {
      await tx.insert(notifications).values({ userId, kind: "overnight", title: summaryText(counts), company: "", url: "/review", score: 0 });
    }
    return true;
  });
}

export async function getLastSummary(db: Db, userId: string) {
  const [row] = await db
    .select()
    .from(overnightRuns)
    .where(and(eq(overnightRuns.userId, userId), isNotNull(overnightRuns.summarizedAt), sql`${overnightRuns.released} > 0`))
    .orderBy(desc(overnightRuns.night))
    .limit(1);
  return row ?? null;
}

/** Where the summary email goes, or null unless the user opted into email alerts. */
export async function summaryEmailAddress(db: Db, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ email: users.email })
    .from(users)
    .innerJoin(userSettings, eq(userSettings.userId, users.id))
    .where(and(eq(users.id, userId), eq(userSettings.feedEmailAlerts, true)))
    .limit(1);
  return row?.email ?? null;
}
