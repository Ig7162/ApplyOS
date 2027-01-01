/**
 * "Comes back by itself" and "never lose": the rows behind domain/auto-return.ts and domain/recovery.ts. Scoped by
 * `userId` except the sweeps the worker runs. Labels only are read out; answers are never returned or logged.
 */
import { and, desc, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import { transitionApplication, TransitionConflictError, type Db } from "@/db/application-transitions";
import { getRunReport } from "@/db/run-reports";
import { answerContexts } from "@/db/xray";
import { applicationEvents, applications, consentGrants, coverLetters, jobPostings, preparedApplications, submissions } from "@/db/schema";
import { isArchived } from "@/domain/archive";
import { decideReturn, nextWaiting, refusedNote, RETURN_URGENT_MS, waitingForSchema, type AskedState, type WaitingFor } from "@/domain/auto-return";
import type { HumanReason } from "@/domain/application-transition";
import { isPrivacyGateNotes, SITE_BLOCKED_MESSAGE } from "@/domain/block-page";
import { isCoverLetterField } from "@/domain/cover-letter";
import type { FillReportEntry } from "@/domain/fill-report";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { KEPT_NOTE, MAX_RECOVERIES, RECOVERY_DELAYS_MS } from "@/domain/recovery";
import { cleanQuestion, questionStatus, type AnswerContext } from "@/domain/xray";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { decryptPrepared } from "@/lib/prepared-crypto";
import { CONSENT_TTL_MS } from "@/db/consent-grants";

const reportEntries = async (db: Db, userId: string, applicationId: string, keyring: EeoKeyring | null): Promise<FillReportEntry[]> => {
  const report = await getRunReport(db, userId, applicationId, keyring);
  if (!report?.readable) return [];
  const { needsYou, ai, filled, autoAck, skipped } = report.view;
  return [...needsYou, ...ai, ...filled, ...autoAck, ...skipped];
};

/** Would a saved answer or a rule settle this report entry today? The fillers' own judgement (domain/xray.ts). */
export function readyNow(entry: FillReportEntry, context: AnswerContext): boolean {
  const q = cleanQuestion({ label: entry.wording ?? entry.label, kind: entry.kind, required: true, options: entry.options, page: null, seen: "now" });
  if (!q || isCoverLetterField({ label: q.label, kind: q.kind })) return false;
  return questionStatus(q, context).status === "ready";
}

/** What each asked question has now: something to answer it with, and whether that is newer than the park. */
async function askedStates(db: Db, userId: string, applicationId: string, waiting: WaitingFor, keyring: EeoKeyring, now: Date): Promise<AskedState[]> {
  const [app] = await db
    .select({ company: applications.company, profileId: applications.candidateProfileId })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
  const [row] = await db
    .select({ answers: preparedApplications.answers })
    .from(preparedApplications)
    .where(and(eq(preparedApplications.applicationId, applicationId), eq(preparedApplications.userId, userId)));
  if (!app || !row) return [];
  const entries = await reportEntries(db, userId, applicationId, keyring);
  const answers = decryptPrepared(row.answers, { userId, applicationId }, keyring) ?? [];
  const context = await (await answerContexts(db, userId, keyring, [app.profileId]))({ applicationId, company: app.company, profileId: app.profileId, aiOn: false });
  const [cover] = await db
    .select({ status: coverLetters.status, updatedAt: coverLetters.updatedAt })
    .from(coverLetters)
    .where(and(eq(coverLetters.applicationId, applicationId), eq(coverLetters.userId, userId)));
  const [grant] = await db
    .select({ createdAt: consentGrants.createdAt })
    .from(consentGrants)
    .where(and(eq(consentGrants.applicationId, applicationId), eq(consentGrants.userId, userId), gte(consentGrants.createdAt, new Date(now.getTime() - CONSENT_TTL_MS))));
  const parkedAt = new Date(waiting.parkedAt);

  return waiting.asked.map(({ label, readyThen }) => {
    const entry = entries.find((e) => e.label === label);
    if (!entry) return { label, ready: false, fresh: false, at: null };
    // The user's own answer on this application (inline fix, answer groups, the consent box).
    // Only open questions are asked, so a saved mark on one was made after it was asked.
    const mine = entry.fix?.state === "SAVED";
    if (mine) {
      const ready = entry.kind === "checkbox" && entry.outcome !== "FILLED" ? grant !== undefined : answers.some((a) => a.labelKey === normalizeLabel(label));
      return { label, ready, fresh: ready, at: ready ? new Date(entry.fix!.at) : null };
    }
    if (isCoverLetterField({ label, kind: entry.kind })) {
      const ready = cover?.status === "APPROVED";
      return { label, ready, fresh: ready && cover.updatedAt >= parkedAt, at: ready ? cover.updatedAt : null };
    }
    // Elsewhere: a learned answer, a saved setup answer or a permission.
    const ready = context !== null && readyNow(entry, context);
    const learnedAt = context?.learned.find((l) => l.labelKey === normalizeLabel(label) && l.updatedAt !== undefined && l.updatedAt >= parkedAt)?.updatedAt ?? null;
    return { label, ready, fresh: ready && (!readyThen || learnedAt !== null), at: learnedAt };
  });
}

/**
 * Called once a park is written: records what it waits for. A question that had been answered when the application
 * came back and is open again is refused from then on, and the user is told.
 */
export async function recordWaiting(
  db: Db,
  userId: string,
  applicationId: string,
  input: { reason: HumanReason; entries: readonly FillReportEntry[]; keyring: EeoKeyring | null; now?: Date },
): Promise<void> {
  const mine = and(eq(preparedApplications.applicationId, applicationId), eq(preparedApplications.userId, userId));
  const [row] = await db.select({ needs: preparedApplications.needs, notes: preparedApplications.notes, waiting: preparedApplications.waiting }).from(preparedApplications).where(mine);
  const [app] = await db
    .select({ company: applications.company, profileId: applications.candidateProfileId })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
  if (!row || !app) return;
  const context = await (await answerContexts(db, userId, input.keyring, [app.profileId]))({ applicationId, company: app.company, profileId: app.profileId, aiOn: false });
  const asked = row.needs.map((label) => {
    const entry = input.entries.find((e) => e.label === label);
    return { label, readyThen: entry !== undefined && context !== null && readyNow(entry, context) };
  });
  const previous = waitingForSchema.safeParse(row.waiting);
  const { waiting, newlyRefused } = nextWaiting({
    previous: previous.success ? previous.data : null,
    asked,
    wall: input.reason === "LOGIN_REQUIRED" || input.reason === "CAPTCHA" || input.reason === "WORKDAY_ACCOUNT" || row.notes.includes(SITE_BLOCKED_MESSAGE) || isPrivacyGateNotes(row.notes),
    now: input.now ?? new Date(),
  });
  const notes = newlyRefused.length > 0 ? [...row.notes, ...newlyRefused.map(refusedNote)].slice(-20) : row.notes;
  await db.update(preparedApplications).set({ waiting, notes }).where(mine);
}

export interface ReturnOptions {
  now?: Date;
  /** A run of this application is still closing its browser. */
  busy?: (applicationId: string) => Promise<boolean>;
  /** The user's own action is what brought us here. */
  answered?: boolean;
}

export interface Returned {
  applicationId: string;
  attemptCount: number;
}

const startOfWindow = (now: Date) => new Date(now.getTime() - 24 * 60 * 60_000);

/**
 * PREPARED -> QUEUED with no tap, when everything asked has a new answer. Null = it stays. Safe to call from anywhere,
 * any number of times: the row is locked and re-read. The daily run cap is not charged. The caller enqueues.
 */
export async function maybeReturn(
  db: Db,
  userId: string,
  applicationId: string,
  keyring: EeoKeyring | null,
  o: ReturnOptions = {},
): Promise<Returned | null> {
  const now = o.now ?? new Date();
  // Without the key no answer can be replayed, so there is nothing to come back with.
  if (!keyring) return null;
  // The last run is still closing its browser: the sweep, or that run itself, takes it afterwards.
  if (await o.busy?.(applicationId)) return null;
  const mine = and(eq(preparedApplications.applicationId, applicationId), eq(preparedApplications.userId, userId));
  const parked = and(eq(applications.id, applicationId), eq(applications.userId, userId), eq(applications.status, "FAILED"), eq(applications.failureCode, "PREPARED"));
  try {
    return await db.transaction(async (tx): Promise<Returned | null> => {
      const [app] = await tx
        .select({ url: applications.jobUrlNormalized, failedAt: applications.failedAt, activeAt: applications.userActiveAt })
        .from(applications)
        .where(parked)
        .for("update");
      // One set aside stays aside until the user restores it.
      if (!app || isArchived({ preparedAt: app.failedAt ?? new Date(0), activeAt: app.activeAt, sent: false }, now)) return null;
      const [row] = await tx.select({ waiting: preparedApplications.waiting }).from(preparedApplications).where(mine);
      const waiting = waitingForSchema.safeParse(row?.waiting);
      if (!waiting.success) return null;
      const [pressed] = await tx.select({ id: submissions.id }).from(submissions).where(eq(submissions.applicationId, applicationId)).limit(1);
      const copies = await tx.select({ closedAt: jobPostings.closedAt }).from(jobPostings).where(eq(jobPostings.urlNormalized, app.url));
      const [today] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(applicationEvents)
        .where(
          and(
            eq(applicationEvents.applicationId, applicationId), eq(applicationEvents.toStatus, "QUEUED"), gte(applicationEvents.createdAt, startOfWindow(now)),
            sql`${applicationEvents.metadata} ->> 'autoReturn' = 'true'`,
          ),
        );
      const states = await askedStates(tx, userId, applicationId, waiting.data, keyring, now);
      const decision = decideReturn({
        waiting: waiting.data, states, submitOnRecord: pressed !== undefined,
        postingClosed: copies.length > 0 && copies.every((c) => c.closedAt !== null), returnsToday: today?.n ?? 0,
      });
      if (!decision.go) return null;
      await tx.update(preparedApplications).set({ waiting: { ...waiting.data, returned: waiting.data.asked.map((a) => a.label) } }).where(mine);
      const next = await transitionApplication(tx, {
        id: applicationId, from: "FAILED", to: "QUEUED", actor: "SYSTEM", message: "Answered; finishing it now", metadata: { autoReturn: true },
      });
      // Just answered: ahead of ordinary work.
      const urgent = o.answered === true || states.some((x) => x.fresh && x.at != null && now.getTime() - x.at.getTime() < RETURN_URGENT_MS);
      await tx
        .update(applications)
        .set({ returnUrgentUntil: urgent ? new Date(now.getTime() + RETURN_URGENT_MS) : null })
        .where(eq(applications.id, applicationId));
      return { applicationId, attemptCount: next.attemptCount };
    });
  } catch (e) {
    if (e instanceof TransitionConflictError) return null;
    throw e;
  }
}

/** Every parked application that may now come back: one user's, or (the worker's backstop) everybody's. */
export async function sweepReturns(
  db: Db,
  keyring: EeoKeyring | null,
  o: ReturnOptions & { userId?: string } = {},
): Promise<Returned[]> {
  if (!keyring) return [];
  const rows = await db
    .select({ id: applications.id, userId: applications.userId })
    .from(applications)
    .innerJoin(preparedApplications, and(eq(preparedApplications.applicationId, applications.id), eq(preparedApplications.userId, applications.userId)))
    .where(
      and(
        eq(applications.status, "FAILED"), eq(applications.failureCode, "PREPARED"), isNotNull(preparedApplications.waiting),
        o.userId ? eq(applications.userId, o.userId) : undefined,
        sql`jsonb_array_length(${preparedApplications.waiting} -> 'asked') > 0`,
      ),
    )
    .limit(500);
  const out: Returned[] = [];
  for (const r of rows) {
    const back = await maybeReturn(db, r.userId, r.id, keyring, o).catch(() => null);
    if (back) out.push(back);
  }
  return out;
}

// ---------- never lose ----------

/** How often this attempt chain was already started again (since the user last queued it). */
export async function recoveriesSoFar(db: Db, applicationId: string): Promise<number> {
  const events = await db
    .select({ actor: applicationEvents.actor, metadata: applicationEvents.metadata })
    .from(applicationEvents)
    .where(and(eq(applicationEvents.applicationId, applicationId), eq(applicationEvents.toStatus, "QUEUED")))
    .orderBy(desc(applicationEvents.createdAt))
    .limit(50);
  let n = 0;
  for (const e of events) {
    if (e.actor === "USER") break;
    if ((e.metadata as Record<string, unknown> | null)?.recovery !== undefined) n += 1;
  }
  return n;
}

/** Null = no restarts left. */
export async function recoveryDelayMs(db: Db, applicationId: string): Promise<{ n: number; delayMs: number } | null> {
  const n = await recoveriesSoFar(db, applicationId);
  return n >= MAX_RECOVERIES ? null : { n: n + 1, delayMs: RECOVERY_DELAYS_MS[n] ?? 0 };
}

/**
 * Before a lost run is ended as PREPARED from outside it (reaper, startup): makes sure there is a row, from its last
 * checkpoint where there is one. A run that had been handed to the user counts as touched by them, so a later return
 * is never submitted without them.
 */
export async function keepAsPrepared(db: Db, userId: string, applicationId: string, note = KEPT_NOTE, now = new Date()): Promise<void> {
  const mine = and(eq(preparedApplications.applicationId, applicationId), eq(preparedApplications.userId, userId));
  const [app] = await db
    .select({ attempt: applications.attemptCount, status: applications.status, reason: applications.humanActionReason })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId), isNull(applications.submittedAt)));
  if (!app) return;
  const handed = app.status === "AWAITING_HUMAN";
  const [row] = await db.select({ notes: preparedApplications.notes, humanTouched: preparedApplications.humanTouched, autoEligible: preparedApplications.autoEligible }).from(preparedApplications).where(mine);
  const notes = [...new Set([note, ...(row?.notes ?? [])])].slice(0, 20);
  if (row) {
    await db
      .update(preparedApplications)
      .set({ checkpoint: false, notes, createdAt: now, ...(handed ? { humanTouched: true, autoEligible: false } : {}) })
      .where(mine);
    return;
  }
  await db
    .insert(preparedApplications)
    .values({
      userId, applicationId, attempt: app.attempt, needs: [], notes, reason: app.reason ?? "UNKNOWN_FIELD",
      humanTouched: handed, autoEligible: !handed, createdAt: now,
    })
    .onConflictDoNothing();
}
