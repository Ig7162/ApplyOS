import { and, count, desc, eq, gte, inArray, isNotNull, lt, or } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, submissions, userSettings } from "@/db/schema";
import { AUTO_SUBMIT_DEFAULTS, autoSubmitSettingsSchema, type AutoSubmitSettings, type GateSnapshot } from "@/domain/auto-submit-gate";

/** Automatic submission: settings, the Submit claim (the double-submit marker) and the evidence. */

export const SCREENSHOT_RETENTION_DAYS = 90;

const utcDayStart = (now: Date) => new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);

export async function getAutoSubmitSettings(db: Db, userId: string): Promise<AutoSubmitSettings> {
  const [row] = await db
    .select({
      enabled: userSettings.autoSubmitEnabled,
      dailyCap: userSettings.autoSubmitDailyCap,
      allowAiEssays: userSettings.autoSubmitAllowAiEssays,
      blockedCompanies: userSettings.autoSubmitBlockedCompanies,
    })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return row ?? { ...AUTO_SUBMIT_DEFAULTS };
}

export async function saveAutoSubmitSettings(db: Db, userId: string, raw: unknown): Promise<AutoSubmitSettings> {
  const s = autoSubmitSettingsSchema.parse(raw);
  const set = {
    autoSubmitEnabled: s.enabled,
    autoSubmitDailyCap: s.dailyCap,
    autoSubmitAllowAiEssays: s.allowAiEssays,
    autoSubmitBlockedCompanies: s.blockedCompanies,
  };
  await db.insert(userSettings).values({ userId, ...set }).onConflictDoUpdate({ target: userSettings.userId, set: { ...set, updatedAt: new Date() } });
  return s;
}

/** Automatic Submit presses since midnight UTC, confirmed or not: an unconfirmed one may have gone through. */
export async function countAutoSubmitsToday(db: Db, userId: string, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(submissions)
    .where(and(eq(submissions.userId, userId), eq(submissions.auto, true), gte(submissions.createdAt, utcDayStart(now))));
  return row?.n ?? 0;
}

/** Null when ApplyOS never pressed Submit on this application (automatically, or for the user). */
export async function getAutoSubmitAttempt(db: Db, applicationId: string): Promise<{ confirmed: boolean } | null> {
  const [row] = await db
    .select({ submittedAt: submissions.submittedAt })
    .from(submissions)
    .where(eq(submissions.applicationId, applicationId))
    .limit(1);
  return row ? { confirmed: row.submittedAt !== null } : null;
}

/** Application id -> confirmed, for those where Submit was pressed. */
export async function listAutoSubmitAttempts(db: Db, applicationIds: string[]): Promise<Map<string, boolean>> {
  if (applicationIds.length === 0) return new Map();
  const rows = await db
    .select({ id: submissions.applicationId, submittedAt: submissions.submittedAt })
    .from(submissions)
    .where(inArray(submissions.applicationId, applicationIds));
  return new Map(rows.map((r) => [r.id, r.submittedAt !== null]));
}

export interface SubmitClaim {
  userId: string;
  applicationId: string;
  attempt: number;
  beforeKey: string;
  gate: GateSnapshot;
  /** "USER" = their own tap (SUBMIT_NOW): no setting or cap, and the run is waiting for them rather than RUNNING. */
  source?: "USER";
}

export type ClaimResult = { ok: true; id: string } | { ok: false; why: "locked" | "off" | "gone" | "cap" | "already" };

/**
 * The durable "Submit is about to be pressed" marker, committed BEFORE the click. In one transaction: the run is still
 * RUNNING for this attempt, the setting is still on, the daily cap has room, and there was no earlier press. For the
 * user's own tap: the run is at the page to review for this attempt, and there was no earlier press. Never while the
 * submit lock is on: turning it on waits for a claim in progress, so nothing claims after the switch is saved.
 */
export async function claimSubmit(db: Db, claim: SubmitClaim, now = new Date()): Promise<ClaimResult> {
  const { userId, applicationId, attempt } = claim;
  const byUser = claim.source === "USER";
  return db.transaction(async (tx): Promise<ClaimResult> => {
    let cap = 0;
    // Locking the settings row serializes one user's claims, so parallel runs cannot pass the cap.
    const [settings] = await tx
      .select({ enabled: userSettings.autoSubmitEnabled, cap: userSettings.autoSubmitDailyCap, locked: userSettings.submitLock })
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .for("update");
    if (settings?.locked) return { ok: false, why: "locked" };
    if (!byUser) {
      if (!settings?.enabled) return { ok: false, why: "off" };
      cap = settings.cap;
    }
    // Locking the application orders this against a cancel or the reaper (transitionApplication reads the marker after).
    const [app] = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.id, applicationId),
          eq(applications.userId, userId),
          eq(applications.attemptCount, attempt),
          byUser
            ? and(eq(applications.status, "AWAITING_HUMAN"), eq(applications.humanActionReason, "FINAL_REVIEW"))
            : eq(applications.status, "RUNNING"),
        ),
      )
      .for("update");
    if (!app) return { ok: false, why: "gone" };
    if (!byUser && (await countAutoSubmitsToday(tx, userId, now)) >= cap) return { ok: false, why: "cap" };
    const [row] = await tx
      .insert(submissions)
      .values({ userId, applicationId, attempt, auto: !byUser, beforeKey: claim.beforeKey, gateSnapshot: claim.gate, createdAt: now })
      .onConflictDoNothing()
      .returning({ id: submissions.id });
    return row ? { ok: true, id: row.id } : { ok: false, why: "already" };
  });
}

/** Only for a claim whose click certainly never happened. */
export async function releaseSubmitClaim(db: Db, userId: string, id: string): Promise<void> {
  await db.delete(submissions).where(and(eq(submissions.id, id), eq(submissions.userId, userId)));
}

export async function recordSubmitOutcome(
  db: Db,
  userId: string,
  id: string,
  outcome: { confirmed: true; afterKey: string | null; now?: Date } | { confirmed: false; gate: GateSnapshot },
): Promise<void> {
  await db
    .update(submissions)
    .set(outcome.confirmed ? { submittedAt: outcome.now ?? new Date(), afterKey: outcome.afterKey } : { gateSnapshot: outcome.gate })
    .where(and(eq(submissions.id, id), eq(submissions.userId, userId)));
}

export interface SubmissionRow {
  applicationId: string;
  auto: boolean;
  submittedAt: Date | null;
  beforeKey: string | null;
  afterKey: string | null;
  createdAt: Date;
}

/** The listed applications' submissions, for their owner only. */
export async function listSubmissions(db: Db, userId: string, applicationIds: string[]): Promise<Map<string, SubmissionRow>> {
  if (applicationIds.length === 0) return new Map();
  const rows = await db
    .select({
      applicationId: submissions.applicationId,
      auto: submissions.auto,
      submittedAt: submissions.submittedAt,
      beforeKey: submissions.beforeKey,
      afterKey: submissions.afterKey,
      createdAt: submissions.createdAt,
    })
    .from(submissions)
    .where(and(eq(submissions.userId, userId), inArray(submissions.applicationId, applicationIds)))
    .orderBy(desc(submissions.createdAt));
  return new Map(rows.map((r) => [r.applicationId, r]));
}

/**
 * Retention, across all users: deletes screenshots older than 90 days. The rows stay, because they are what stops a
 * second automatic submission.
 */
export async function deleteOldScreenshots(db: Db, remove: (key: string) => Promise<void>, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - SCREENSHOT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ id: submissions.id, beforeKey: submissions.beforeKey, afterKey: submissions.afterKey })
    .from(submissions)
    .where(and(lt(submissions.createdAt, cutoff), or(isNotNull(submissions.beforeKey), isNotNull(submissions.afterKey))))
    .limit(500);
  let removed = 0;
  for (const row of rows) {
    for (const key of [row.beforeKey, row.afterKey]) {
      if (!key) continue;
      await remove(key);
      removed += 1;
    }
    await db.update(submissions).set({ beforeKey: null, afterKey: null }).where(eq(submissions.id, row.id));
  }
  return removed;
}
