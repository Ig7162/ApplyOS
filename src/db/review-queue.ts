/** Owner-scoped reads for the review queue (/review) and its nav badge. */
import { and, asc, count, desc, eq, gte, inArray, isNull, notInArray, or } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { listProofs, type StoredProof } from "@/db/form-proofs";
import { listReportCounts } from "@/db/run-reports";
import { savedAccountsFor } from "@/db/workday-accounts";
import { applications, tailoredResumes } from "@/db/schema";
import type { ReportCounts } from "@/domain/fill-report";
import type { HumanReason } from "@/domain/application-transition";
import type { WorkdayAccountStatus } from "@/domain/workday-account";

export interface ReviewItem {
  id: string;
  company: string;
  role: string;
  reason: HumanReason | null;
  waitingSince: Date | null;
  counts: ReportCounts | null;
  /** The current attempt's form check. Absent = not checked. */
  proof?: StoredProof | null;
  /** An account saved for this employer: the words say what is really needed. */
  savedAccount?: WorkdayAccountStatus | undefined;
}

export interface QueueItem {
  id: string;
  company: string;
  role: string;
}

export interface ReviewQueue {
  /** Oldest wait first. */
  awaiting: ReviewItem[];
  running: QueueItem[];
  /** In the order they were queued, so index + 1 is the position. */
  queued: QueueItem[];
}

export async function getReviewQueue(db: Db, userId: string): Promise<ReviewQueue> {
  const rows = await db
    .select({
      id: applications.id,
      company: applications.company,
      role: applications.role,
      status: applications.status,
      reason: applications.humanActionReason,
      waitingSince: applications.awaitingHumanSince,
      jobUrl: applications.jobUrl,
    })
    .from(applications)
    .where(and(eq(applications.userId, userId), inArray(applications.status, ["AWAITING_HUMAN", "RUNNING", "QUEUED"])))
    .orderBy(asc(applications.queuedAt), asc(applications.id));

  const waiting = rows
    .filter((r) => r.status === "AWAITING_HUMAN")
    .sort((a, b) => (a.waitingSince?.getTime() ?? 0) - (b.waitingSince?.getTime() ?? 0));
  const counts = await listReportCounts(db, userId, waiting.map((r) => r.id));
  const proofs = await listProofs(db, userId, waiting.map((r) => r.id));
  const accounts = await savedAccountsFor(db, userId, waiting);
  const plain = (status: "RUNNING" | "QUEUED") =>
    rows.filter((r) => r.status === status).map(({ id, company, role }) => ({ id, company, role }));

  return {
    awaiting: waiting.map(({ id, company, role, reason, waitingSince }) => ({ id, company, role, reason, waitingSince, counts: counts.get(id) ?? null, proof: proofs.get(id) ?? null, ...(accounts.has(id) ? { savedAccount: accounts.get(id) } : {}) })),
    running: plain("RUNNING"),
    queued: plain("QUEUED"),
  };
}

export async function countAwaitingReview(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.status, "AWAITING_HUMAN")));
  return row?.n ?? 0;
}

export interface UnfinishedItem {
  id: string;
  company: string;
  role: string;
  jobUrl: string;
  failureCode: string | null;
  failedAt: Date;
}

const UNFINISHED_DAYS = 7;

/** Runs that ended without a form for the user, newest first: failed ones of the last week. Never discarded ones. */
export async function listUnfinished(db: Db, userId: string, now = new Date()): Promise<UnfinishedItem[]> {
  const rows = await db
    .select({ id: applications.id, company: applications.company, role: applications.role, jobUrl: applications.jobUrl, failureCode: applications.failureCode, failedAt: applications.failedAt })
    .from(applications)
    .where(and(
      eq(applications.userId, userId), eq(applications.status, "FAILED"),
      or(isNull(applications.failureCode), notInArray(applications.failureCode, ["PREPARED", "CANCELLED"])),
      gte(applications.failedAt, new Date(now.getTime() - UNFINISHED_DAYS * 24 * 60 * 60_000)),
    ))
    .orderBy(desc(applications.failedAt), asc(applications.id));
  return rows.flatMap(({ failedAt, ...r }) => (failedAt ? [{ ...r, failedAt }] : []));
}

export async function countSubmittedSince(db: Db, userId: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.status, "SUBMITTED"), gte(applications.submittedAt, since)));
  return row?.n ?? 0;
}

export interface ReviewCardDetail {
  jobUrl: string;
  /** A tailored resume is written and not yet approved. */
  draftResume: boolean;
}

/** What a review card shows beyond the queue row. Ids that are not this user's are absent. */
export async function getReviewCardDetails(db: Db, userId: string, ids: readonly string[]): Promise<Map<string, ReviewCardDetail>> {
  if (ids.length === 0) return new Map();
  const [apps, drafts] = await Promise.all([
    db.select({ id: applications.id, jobUrl: applications.jobUrl }).from(applications).where(and(eq(applications.userId, userId), inArray(applications.id, [...ids]))),
    db
      .select({ applicationId: tailoredResumes.applicationId })
      .from(tailoredResumes)
      .where(and(eq(tailoredResumes.userId, userId), eq(tailoredResumes.status, "DRAFT"), inArray(tailoredResumes.applicationId, [...ids]))),
  ]);
  const drafted = new Set(drafts.map((d) => d.applicationId));
  return new Map(apps.map((a) => [a.id, { jobUrl: a.jobUrl, draftResume: drafted.has(a.id) }]));
}
