import { and, desc, eq, gte, inArray, lt } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, runReports } from "@/db/schema";
import {
  buildReportView,
  fillReportEntriesSchema,
  REPORT_MAX_ENTRIES,
  reportCountsSchema,
  reportEntry,
  type FillReportEntry,
  type ReportCounts,
  type ReportView,
} from "@/domain/fill-report";
import type { PastReport } from "@/domain/question-forecast";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { decryptReport, encryptReport, reportEnvelopeSchema } from "@/lib/report-crypto";

export const REPORT_RETENTION_DAYS = 30;

export interface SaveRunReport {
  userId: string;
  applicationId: string;
  attempt: number;
  entries: readonly FillReportEntry[];
}

/**
 * Upserts the report of one attempt (safe to repeat). Entries are re-sanitized here; without a key every value is
 * dropped rather than stored in the clear. False when the application is not this user's.
 */
export async function saveRunReport(db: Db, report: SaveRunReport, keyring: EeoKeyring | null): Promise<boolean> {
  const { userId, applicationId, attempt } = report;
  const [owned] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!owned) return false;

  const clean = fillReportEntriesSchema.parse(report.entries.slice(0, REPORT_MAX_ENTRIES).map((e) => reportEntry(e)));
  const stored = keyring
    ? encryptReport(clean, { userId, applicationId, attempt }, keyring)
    : clean.map((e) => ({ label: e.label, kind: e.kind, required: e.required, outcome: e.outcome, source: e.source, ...(e.options ? { options: e.options } : {}), ...(e.fix ? { fix: e.fix } : {}) }));
  const counts = buildReportView(clean).counts;
  await db
    .insert(runReports)
    .values({ userId, applicationId, attempt, entries: stored, counts })
    .onConflictDoUpdate({
      target: [runReports.applicationId, runReports.attempt],
      set: { entries: stored, counts, createdAt: new Date() },
      setWhere: eq(runReports.userId, userId),
    });
  return true;
}

export type RunReport =
  | { readable: true; view: ReportView; valuesStored: boolean; savedAt: Date }
  | { readable: false; counts: ReportCounts; savedAt: Date };

/** The report of the application's CURRENT attempt, for its owner only. Null when there is none. */
export async function getRunReport(db: Db, userId: string, applicationId: string, keyring: EeoKeyring | null): Promise<RunReport | null> {
  const [row] = await db
    .select({ entries: runReports.entries, counts: runReports.counts, attempt: runReports.attempt, savedAt: runReports.createdAt })
    .from(runReports)
    .innerJoin(applications, and(eq(applications.id, runReports.applicationId), eq(applications.attemptCount, runReports.attempt)))
    .where(and(eq(runReports.applicationId, applicationId), eq(runReports.userId, userId), eq(applications.userId, userId)))
    .limit(1);
  if (!row) return null;

  const envelope = reportEnvelopeSchema.safeParse(row.entries);
  if (envelope.success) {
    const entries = decryptReport(envelope.data, { userId, applicationId, attempt: row.attempt }, keyring);
    if (entries) return { readable: true, view: buildReportView(entries), valuesStored: true, savedAt: row.savedAt };
  } else {
    const plain = fillReportEntriesSchema.safeParse(row.entries);
    if (plain.success) return { readable: true, view: buildReportView(plain.data), valuesStored: false, savedAt: row.savedAt };
  }
  return { readable: false, counts: reportCountsSchema.parse(row.counts), savedAt: row.savedAt };
}

/**
 * The entries of the earlier attempt that filled the most, when it filled more than `than`. Null when none did (or its
 * report cannot be read).
 */
export async function furthestEarlierEntries(
  db: Db, userId: string, applicationId: string, attempt: number, than: number, keyring: EeoKeyring | null,
): Promise<FillReportEntry[] | null> {
  const rows = await db
    .select({ attempt: runReports.attempt, entries: runReports.entries, counts: runReports.counts })
    .from(runReports)
    .where(and(eq(runReports.applicationId, applicationId), eq(runReports.userId, userId), lt(runReports.attempt, attempt)))
    .orderBy(desc(runReports.attempt));
  let best: (typeof rows)[number] | undefined;
  let filled = than;
  for (const row of rows) {
    const counts = reportCountsSchema.safeParse(row.counts).data;
    if (counts && counts.filled + counts.ai > filled) [best, filled] = [row, counts.filled + counts.ai];
  }
  if (!best) return null;
  const envelope = reportEnvelopeSchema.safeParse(best.entries);
  return envelope.success
    ? decryptReport(envelope.data, { userId, applicationId, attempt: best.attempt }, keyring)
    : (fillReportEntriesSchema.safeParse(best.entries).data ?? null);
}

/** Labels the user answered on any attempt of this application (their own fix, or typed on the page). */
export async function listUserAnswered(db: Db, userId: string, applicationId: string, keyring: EeoKeyring | null): Promise<Set<string>> {
  const rows = await db
    .select({ attempt: runReports.attempt, entries: runReports.entries })
    .from(runReports)
    .where(and(eq(runReports.applicationId, applicationId), eq(runReports.userId, userId)));
  return new Set(
    rows.flatMap(({ attempt, entries: stored }) => {
      const envelope = reportEnvelopeSchema.safeParse(stored);
      const entries = envelope.success
        ? decryptReport(envelope.data, { userId, applicationId, attempt }, keyring)
        : fillReportEntriesSchema.safeParse(stored).data;
      return (entries ?? []).filter((e) => e.fix || e.source === "you").map((e) => e.label);
    }),
  );
}

const PAST_REPORTS_MAX = 200;

/**
 * The user's recent reports, newest first, for the question forecast: labels, kinds, outcomes and option texts (page
 * text) only, never values. `wanted` skips a report before it is decrypted. Unreadable ones are left out.
 */
export async function listPastReports(db: Db, userId: string, keyring: EeoKeyring | null, wanted: (jobUrl: string) => boolean, since?: Date): Promise<PastReport[]> {
  const rows = await db
    .select({
      applicationId: runReports.applicationId, attempt: runReports.attempt, entries: runReports.entries,
      jobUrl: applications.jobUrl, company: applications.company,
    })
    .from(runReports)
    .innerJoin(applications, eq(applications.id, runReports.applicationId))
    .where(and(eq(runReports.userId, userId), eq(applications.userId, userId), since ? gte(runReports.createdAt, since) : undefined))
    .orderBy(desc(runReports.createdAt))
    .limit(PAST_REPORTS_MAX);

  return rows.flatMap(({ applicationId, attempt, entries: stored, jobUrl, company }) => {
    if (!wanted(jobUrl)) return [];
    const envelope = reportEnvelopeSchema.safeParse(stored);
    const entries = envelope.success
      ? decryptReport(envelope.data, { userId, applicationId, attempt }, keyring)
      : fillReportEntriesSchema.safeParse(stored).data;
    if (!entries) return [];
    return [{
      applicationId, jobUrl, company,
      entries: entries.map((e) => ({ label: e.label, kind: e.kind, required: e.required, outcome: e.outcome, source: e.source, ...(e.options ? { options: e.options } : {}) })),
    }];
  });
}

/** Counts of each listed application's current attempt, for this user only. */
export async function listReportCounts(db: Db, userId: string, applicationIds: string[]): Promise<Map<string, ReportCounts>> {
  if (applicationIds.length === 0) return new Map();
  const rows = await db
    .select({ id: runReports.applicationId, counts: runReports.counts })
    .from(runReports)
    .innerJoin(applications, and(eq(applications.id, runReports.applicationId), eq(applications.attemptCount, runReports.attempt)))
    .where(and(eq(runReports.userId, userId), eq(applications.userId, userId), inArray(runReports.applicationId, applicationIds)));
  return new Map(
    rows.flatMap((r) => {
      const counts = reportCountsSchema.safeParse(r.counts);
      return counts.success ? [[r.id, counts.data] as const] : [];
    }),
  );
}

/** Retention. Deliberately across all users: a maintenance delete by age. */
export async function deleteOldRunReports(db: Db, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - REPORT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const gone = await db.delete(runReports).where(lt(runReports.createdAt, cutoff)).returning({ id: runReports.id });
  return gone.length;
}

/** Who has a report saved since `since`. Deliberately across all users: the worker's weekly reminder. */
export async function listRecentReportUsers(db: Db, since: Date): Promise<string[]> {
  const rows = await db.selectDistinct({ userId: runReports.userId }).from(runReports).where(gte(runReports.createdAt, since));
  return rows.map((r) => r.userId);
}
