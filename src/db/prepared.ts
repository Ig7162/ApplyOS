/** Prepared applications (domain/prepared.ts). Every function but the retention one is scoped by `userId`. */
import { and, asc, count, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { transitionApplication, type Db } from "@/db/application-transitions";
import { listProofs, type StoredProof } from "@/db/form-proofs";
import { listReportCounts } from "@/db/run-reports";
import { applications, jobPostings, notifications, preparedApplications, userSettings } from "@/db/schema";
import { type HumanReason } from "@/domain/application-transition";
import {
  DEFAULT_PARK_AFTER_MINUTES,
  PREPARED_RETENTION_DAYS,
  preparedTitle,
  replayMayAutoSubmit,
  type PreparedAnswer,
} from "@/domain/prepared";
import { preparedEnding } from "@/domain/ending";
import { keepOpenSchema, keepOpenSeconds } from "@/domain/hold-policy";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { decryptPrepared, encryptPrepared } from "@/lib/prepared-crypto";

/** "How long to keep a form open for me", and the longest presence alone holds it. */
export async function getHoldSettings(db: Db, userId: string): Promise<{ keepOpenSeconds: number; parkAfterMinutes: number }> {
  const [row] = await db
    .select({ keepOpenSeconds: userSettings.keepOpenSeconds, parkAfterMinutes: userSettings.parkAfterMinutes, freeSlotAfterMinutes: userSettings.freeSlotAfterMinutes })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return { keepOpenSeconds: keepOpenSeconds(row), parkAfterMinutes: row?.parkAfterMinutes ?? DEFAULT_PARK_AFTER_MINUTES };
}

export async function setKeepOpenSeconds(db: Db, userId: string, raw: unknown): Promise<number> {
  const value = keepOpenSchema.parse(raw);
  // Presence may hold a form at least as long as the chosen time.
  const parkAfterMinutes = Math.max(DEFAULT_PARK_AFTER_MINUTES, Math.ceil(value / 60));
  await db
    .insert(userSettings)
    .values({ userId, keepOpenSeconds: value, parkAfterMinutes })
    .onConflictDoUpdate({ target: userSettings.userId, set: { keepOpenSeconds: value, parkAfterMinutes, updatedAt: new Date() } });
  return value;
}

export interface SavePrepared {
  userId: string;
  applicationId: string;
  attempt: number;
  answers: PreparedAnswer[];
  needs: string[];
  notes: string[];
  reason: HumanReason;
  humanTouched: boolean;
  tailoredResumeId: string | null;
  /** Saved mid-run against a crash, not a park. */
  checkpoint?: boolean;
}

export interface PriorPrepared {
  checkpoint: boolean;
  answers: PreparedAnswer[];
  humanTouched: boolean;
  autoEligible: boolean;
}

/** Upsert. Without a key no answers are stored. False when the application is not this user's. */
export async function savePrepared(db: Db, p: SavePrepared, keyring: EeoKeyring | null, now = new Date()): Promise<boolean> {
  const { userId, applicationId, answers, ...rest } = p;
  const [owned] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!owned) return false;
  const [before] = await db
    .select({ humanTouched: preparedApplications.humanTouched, autoEligible: preparedApplications.autoEligible })
    .from(preparedApplications)
    .where(and(eq(preparedApplications.applicationId, applicationId), eq(preparedApplications.userId, userId)));
  const humanTouched = p.humanTouched || (before?.humanTouched ?? false);
  const row = {
    ...rest,
    checkpoint: p.checkpoint ?? false,
    answers: keyring && answers.length > 0 ? encryptPrepared(answers, { userId, applicationId }, keyring) : null,
    humanTouched,
    autoEligible: (before?.autoEligible ?? true) && replayMayAutoSubmit({ humanTouched, answers, notes: p.notes }),
    createdAt: now,
  };
  await db
    .insert(preparedApplications)
    .values({ userId, applicationId, ...row })
    .onConflictDoUpdate({ target: preparedApplications.applicationId, set: row, setWhere: eq(preparedApplications.userId, userId) });
  return true;
}

/** What an earlier park left for this run. Null when there was none. */
export async function loadPrepared(db: Db, userId: string, applicationId: string, keyring: EeoKeyring | null): Promise<PriorPrepared | null> {
  const [row] = await db
    .select()
    .from(preparedApplications)
    .where(and(eq(preparedApplications.applicationId, applicationId), eq(preparedApplications.userId, userId)));
  if (!row) return null;
  return {
    answers: decryptPrepared(row.answers, { userId, applicationId }, keyring) ?? [],
    humanTouched: row.humanTouched,
    autoEligible: row.autoEligible,
    checkpoint: row.checkpoint,
  };
}

export interface PreparedItem {
  jobUrl: string;
  id: string;
  company: string;
  role: string;
  preparedAt: Date;
  needs: string[];
  notes: string[];
  reason: HumanReason | null;
  humanTouched: boolean;
  tailored: boolean;
  /** Answers are stored, so the form comes back as it was. */
  saved: boolean;
  postingClosed: boolean;
  /** Fields the run filled (run report counts); unknown when there is no report (they are deleted after 30 days). */
  filled?: number;
  /** The current attempt's form check. Absent = not checked, so never "Ready". */
  proof?: StoredProof | null;
}

const isPrepared = (userId: string) =>
  and(eq(applications.userId, userId), eq(applications.status, "FAILED"), eq(applications.failureCode, "PREPARED"));

const filledCount = (c: { filled: number; ai: number } | undefined): { filled?: number } => (c ? { filled: c.filled + c.ai } : {});

/** Closed = the job feed knows the posting and no copy of it is still open. */
function postingClosedSql() {
  const posting = (closed: boolean) =>
    sql`exists (select 1 from ${jobPostings} where ${jobPostings.urlNormalized} = ${applications.jobUrlNormalized} and ${closed ? isNotNull(jobPostings.closedAt) : isNull(jobPostings.closedAt)})`;
  return sql<boolean>`${posting(true)} and not ${posting(false)}`;
}

/** Oldest first. `applicationId` narrows it to one. */
export async function listPrepared(db: Db, userId: string, applicationId?: string): Promise<PreparedItem[]> {
  const rows = await db
    .select({
      id: applications.id,
      company: applications.company,
      role: applications.role,
      jobUrl: applications.jobUrl,
      failedAt: applications.failedAt,
      needs: preparedApplications.needs,
      notes: preparedApplications.notes,
      reason: preparedApplications.reason,
      humanTouched: preparedApplications.humanTouched,
      tailoredResumeId: preparedApplications.tailoredResumeId,
      saved: sql<boolean>`${preparedApplications.answers} is not null`,
      postingClosed: postingClosedSql(),
    })
    .from(applications)
    .leftJoin(preparedApplications, and(eq(preparedApplications.applicationId, applications.id), eq(preparedApplications.userId, userId)))
    .where(and(isPrepared(userId), applicationId ? eq(applications.id, applicationId) : undefined))
    .orderBy(asc(applications.failedAt), asc(applications.id));
  const counts = await listReportCounts(db, userId, rows.map((r) => r.id));
  const proofs = await listProofs(db, userId, rows.map((r) => r.id));
  return rows.map(({ failedAt, tailoredResumeId, needs, notes, humanTouched, saved, ...r }) => ({
    ...r,
    preparedAt: failedAt ?? new Date(0),
    needs: needs ?? [],
    notes: notes ?? [],
    humanTouched: humanTouched ?? false,
    tailored: tailoredResumeId !== null,
    saved: saved === true,
    ...filledCount(counts.get(r.id)),
    proof: proofs.get(r.id) ?? null,
  }));
}

export async function countPrepared(db: Db, userId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(applications).where(isPrepared(userId));
  return row?.n ?? 0;
}

/** Parked ones that wait for the user: not those where nothing more can be done (domain/ending.ts "CANT"). For the badge. */
export async function countPreparedForUser(db: Db, userId: string): Promise<number> {
  const rows = await db
    .select({ notes: preparedApplications.notes, reason: preparedApplications.reason, postingClosed: postingClosedSql() })
    .from(applications)
    .leftJoin(preparedApplications, and(eq(preparedApplications.applicationId, applications.id), eq(preparedApplications.userId, userId)))
    .where(isPrepared(userId));
  return rows.filter((r) => preparedEnding({ reason: r.reason, needs: [], notes: r.notes ?? [], postingClosed: r.postingClosed }).ending !== "CANT").length;
}

/** Locks the row if it is this user's and still prepared, so "open" and "discard" cannot both win. */
async function lockPrepared(tx: Db, userId: string, id: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, id), isPrepared(userId)))
    .for("update");
  return row !== undefined;
}

/**
 * "Open & finish": FAILED(PREPARED) -> QUEUED. The daily run cap is not charged again. Null when it is not this user's
 * or no longer prepared. The caller enqueues the job. `approved`: "Looks good" pressed on what the form held.
 */
export async function resumePrepared(db: Db, userId: string, id: string, options: { approved?: boolean } = {}) {
  const app = await db.transaction(async (tx) => {
    if (!(await lockPrepared(tx, userId, id))) return null;
    await tx.update(applications).set({ approvedAt: options.approved ? new Date() : null }).where(and(eq(applications.id, id), eq(applications.userId, userId)));
    return transitionApplication(tx, {
      id, from: "FAILED", to: "QUEUED", actor: "USER", message: options.approved ? "You said it looks good; filling it again" : "Opening the prepared application",
    });
  });
  if (app) await refreshPreparedNotification(db, userId);
  return app;
}

export async function discardPrepared(db: Db, userId: string, id: string): Promise<boolean> {
  const done = await db.transaction(async (tx) => {
    if (!(await lockPrepared(tx, userId, id))) return false;
    await tx
      .update(applications)
      .set({ failureCode: "CANCELLED", failureReason: "Prepared application discarded by user" })
      .where(and(eq(applications.id, id), eq(applications.userId, userId)));
    await tx.delete(preparedApplications).where(and(eq(preparedApplications.applicationId, id), eq(preparedApplications.userId, userId)));
    return true;
  });
  if (done) await refreshPreparedNotification(db, userId);
  return done;
}

/** Retention, across all users: the answers go, the application stays prepared (it never expires). */
export async function expirePreparedAnswers(db: Db, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - PREPARED_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const gone = await db
    .update(preparedApplications)
    .set({ answers: null })
    .where(and(isNotNull(preparedApplications.answers), lt(preparedApplications.createdAt, cutoff)))
    .returning({ id: preparedApplications.applicationId });
  return gone.length;
}

const unreadPrepared = (userId: string) =>
  and(eq(notifications.userId, userId), eq(notifications.kind, "prepared"), isNull(notifications.readAt));

/** Something was just parked: one unread alert with the current count (a new row, so the bell announces it). Returns it. */
export async function announcePrepared(db: Db, userId: string): Promise<number> {
  const n = await countPrepared(db, userId);
  await db.transaction(async (tx) => {
    await tx.delete(notifications).where(unreadPrepared(userId));
    if (n === 0) return;
    await tx.insert(notifications).values({ userId, kind: "prepared", title: preparedTitle(n), company: "", url: "/review", score: 0 });
  });
  return n;
}

/** One was opened or discarded: correct the unread alert without announcing anything. */
async function refreshPreparedNotification(db: Db, userId: string): Promise<void> {
  const n = await countPrepared(db, userId);
  if (n === 0) await db.delete(notifications).where(unreadPrepared(userId));
  else await db.update(notifications).set({ title: preparedTitle(n) }).where(unreadPrepared(userId));
}
