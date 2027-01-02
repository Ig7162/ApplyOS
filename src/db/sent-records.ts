/** The lasting record of what a company received. Owner-scoped; personal data: never log it. */
import { and, count, eq, isNull } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, applicationTailoring, runReports, sentRecords } from "@/db/schema";
import { fillReportEntriesSchema, type FillReportEntry } from "@/domain/fill-report";
import { sentAnswers, sentResumeKey, type SentAnswers } from "@/domain/sent-record";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { decryptReport, reportEnvelopeSchema } from "@/lib/report-crypto";
import { decryptSent, encryptSent } from "@/lib/sent-crypto";
import { newSentKey, resumeKeyOwner, storageKeyOwner, type ObjectStorage } from "@/lib/storage";

const SWEEP_BATCH = 50;
const POSTING_MAX = 20_000;

/** Our own copy, so a replaced or removed resume file does not take the record's with it. Null when it is gone. */
async function copyResume(storage: ObjectStorage, userId: string, source: string): Promise<string | null> {
  if (resumeKeyOwner(source) !== userId) return null;
  const bytes = await storage.get(source);
  if (!bytes) return null;
  const key = newSentKey(userId, source.endsWith(".docx") ? "docx" : "pdf");
  await storage.put(key, bytes);
  return key;
}

/**
 * Keeps what was sent for one SUBMITTED application, once. `posting` is the post as this run read it; without it, the
 * captured text on file. False when there is nothing to keep, it is kept (or was deleted) already, or it is not theirs.
 */
export async function recordSent(db: Db, storage: ObjectStorage, keyring: EeoKeyring | null, userId: string, applicationId: string, posting?: string): Promise<boolean> {
  const [app] = await db
    .select({ attempt: applications.attemptCount, sentAt: applications.submittedAt })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId), eq(applications.status, "SUBMITTED")));
  if (!app?.sentAt) return false;
  const [have] = await db.select({ id: sentRecords.applicationId }).from(sentRecords).where(eq(sentRecords.applicationId, applicationId));
  if (have) return false;

  const [report] = await db
    .select({ entries: runReports.entries })
    .from(runReports)
    .where(and(eq(runReports.applicationId, applicationId), eq(runReports.userId, userId), eq(runReports.attempt, app.attempt)));
  let entries: FillReportEntry[] | null = null;
  let valuesStored = false;
  if (report) {
    const envelope = reportEnvelopeSchema.safeParse(report.entries);
    entries = envelope.success
      ? decryptReport(envelope.data, { userId, applicationId, attempt: app.attempt }, keyring)
      : (fillReportEntriesSchema.safeParse(report.entries).data ?? null);
    valuesStored = envelope.success;
    // Encrypted and no key here to read it: not made now, so a later sweep with the key still can.
    if (envelope.success && entries === null) return false;
  }
  const [captured] = await db
    .select({ text: applicationTailoring.postingText })
    .from(applicationTailoring)
    .where(and(eq(applicationTailoring.applicationId, applicationId), eq(applicationTailoring.userId, userId)));
  const text = (posting?.trim() || captured?.text?.trim() || "").slice(0, POSTING_MAX) || null;
  if (!entries && !text) return false;

  // A report saved without a key holds no values: it is not a record of the answers.
  const answers = entries && valuesStored && keyring ? encryptSent(sentAnswers(entries), { userId, applicationId }, keyring) : null;
  const resume = entries ? sentResumeKey(entries) : null;
  const resumeKey = resume ? await copyResume(storage, userId, resume.key) : null;
  const rows = await db
    .insert(sentRecords)
    .values({ applicationId, userId, attempt: app.attempt, sentAt: app.sentAt, answers, resumeKey, resumeTailored: resume?.tailored ?? false, posting: text })
    .onConflictDoNothing({ target: sentRecords.applicationId })
    .returning({ id: sentRecords.applicationId });
  if (rows.length === 0 && resumeKey) await storage.delete(resumeKey);
  return rows.length > 0;
}

/**
 * Keeps the record for submitted applications that have none yet and still have their run report (whatever path marked
 * them submitted). Deliberately across all users: a maintenance job. Runs before old reports are deleted.
 */
export async function sweepSentRecords(db: Db, storage: ObjectStorage, keyring: EeoKeyring | null): Promise<number> {
  const due = await db
    .select({ id: applications.id, userId: applications.userId })
    .from(applications)
    .innerJoin(runReports, and(eq(runReports.applicationId, applications.id), eq(runReports.attempt, applications.attemptCount)))
    .leftJoin(sentRecords, eq(sentRecords.applicationId, applications.id))
    .where(and(eq(applications.status, "SUBMITTED"), isNull(sentRecords.applicationId)))
    .limit(SWEEP_BATCH);
  let made = 0;
  for (const a of due) if (await recordSent(db, storage, keyring, a.userId, a.id)) made += 1;
  return made;
}

export type SentView =
  | { state: "none" }
  | { state: "deleted" }
  | {
      state: "kept";
      sentAt: Date;
      /** Null: none were kept, or no key here can read them. */
      answers: SentAnswers | null;
      locked: boolean;
      resume: { key: string; tailored: boolean } | null;
      posting: string | null;
    };

export async function getSentRecord(db: Db, userId: string, applicationId: string, keyring: EeoKeyring | null): Promise<SentView> {
  const [row] = await db.select().from(sentRecords).where(and(eq(sentRecords.applicationId, applicationId), eq(sentRecords.userId, userId)));
  if (!row) return { state: "none" };
  if (row.deletedAt) return { state: "deleted" };
  const answers = row.answers ? decryptSent(row.answers, { userId, applicationId }, keyring) : null;
  return {
    state: "kept",
    sentAt: row.sentAt,
    answers,
    locked: row.answers !== null && answers === null,
    resume: row.resumeKey && storageKeyOwner(row.resumeKey) === userId ? { key: row.resumeKey, tailored: row.resumeTailored } : null,
    posting: row.posting,
  };
}

/** Empties the record and removes its resume copy. The empty row stays, so the sweep does not bring it back. */
export async function deleteSentRecord(db: Db, storage: ObjectStorage, userId: string, applicationId: string, now = new Date()): Promise<boolean> {
  const mine = and(eq(sentRecords.applicationId, applicationId), eq(sentRecords.userId, userId));
  const [row] = await db.select({ resumeKey: sentRecords.resumeKey }).from(sentRecords).where(mine);
  if (!row) return false;
  await db.update(sentRecords).set({ answers: null, resumeKey: null, posting: null, deletedAt: now }).where(mine);
  if (row.resumeKey && storageKeyOwner(row.resumeKey) === userId) await storage.delete(row.resumeKey);
  return true;
}

export async function countSentRecords(db: Db, userId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(sentRecords).where(and(eq(sentRecords.userId, userId), isNull(sentRecords.deletedAt)));
  return row?.n ?? 0;
}

/** Key rotation (db:encrypt-eeo): these are kept for good, so they must move to the new key. Counts only. */
export async function reencryptSentRecords(db: Db, keyring: EeoKeyring, options: { dryRun?: boolean } = {}): Promise<{ scanned: number; rotated: number; failed: number }> {
  const out = { scanned: 0, rotated: 0, failed: 0 };
  const rows = await db.select({ id: sentRecords.applicationId, userId: sentRecords.userId, answers: sentRecords.answers }).from(sentRecords);
  for (const row of rows) {
    if (!row.answers) continue;
    out.scanned += 1;
    if (row.answers.kid === keyring.current.id) continue;
    const binding = { userId: row.userId, applicationId: row.id };
    const answers = decryptSent(row.answers, binding, keyring);
    if (!answers) {
      out.failed += 1;
      continue;
    }
    if (!options.dryRun) await db.update(sentRecords).set({ answers: encryptSent(answers, binding, keyring) }).where(and(eq(sentRecords.applicationId, row.id), eq(sentRecords.userId, row.userId)));
    out.rotated += 1;
  }
  return out;
}
