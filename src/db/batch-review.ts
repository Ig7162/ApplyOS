/** Owner-scoped reads for batch review mode (/review/batch). Report entries hold personal data: never log them. */
import { getJobSearches } from "@/db/job-searches";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { estimateByUrl } from "@/db/closing-soon";
import type { Db } from "@/db/application-transitions";
import { getFitProfile } from "@/db/jobs";
import { getOvernightSettings } from "@/db/overnight-settings";
import { preparedEnding, type Ending } from "@/domain/ending";
import { waitingEnding } from "@/domain/turn";
import { listPrepared, type PreparedItem } from "@/db/prepared";
import { getReviewQueue } from "@/db/review-queue";
import { getRunReport, type RunReport } from "@/db/run-reports";
import { applications, jobPostings, tailoredResumes } from "@/db/schema";
import { isFromLastNight, mergeBatch, morningStack, type BatchEntry, type BatchSort } from "@/domain/batch-review";
import { bestScoreFit } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { detectAts } from "@/domain/job-url";
import type { EeoKeyring } from "@/lib/eeo-crypto";

/** Cards loaded at once, in the chosen order. The rest move up as these are dealt with. */
export const BATCH_LIMIT = 50;

export interface BatchCard extends BatchEntry {
  ats: string | null;
  /** Null when the job feed does not know the posting. */
  fit: number | null;
  report: RunReport | null;
  tailored: "DRAFT" | "APPROVED" | "REJECTED" | null;
  /** The worker's handoff note, including why it was not submitted automatically. Waiting cards only. */
  detail: string | null;
  prepared: PreparedItem | null;
  postingClosed: boolean;
}

export interface Batch {
  cards: BatchCard[];
  total: number;
  /** How many of `total` are ready to submit. */
  ready: number;
  sort: BatchSort;
}

const DONE: Readonly<Partial<Record<Ending, 1 | 2>>> = { READY: 2, CHECK: 1 };

async function entries(db: Db, userId: string, now: Date): Promise<{ all: BatchEntry[]; prepared: PreparedItem[]; done: ReadonlyMap<string, 0 | 1 | 2> }> {
  const [queue, prepared] = await Promise.all([getReviewQueue(db, userId), listPrepared(db, userId, undefined, now)]);
  const endings = [...queue.awaiting.map((a) => [a.id, waitingEnding(a)] as const), ...prepared.map((p) => [p.id, preparedEnding(p).ending] as const)];
  return { all: mergeBatch(queue.awaiting, prepared), prepared, done: new Map(endings.map(([id, ending]) => [id, (ending && DONE[ending]) ?? 0])) };
}

/** EEO values are never sanitized into a report; this drops them again in case an old row holds one. */
function withoutEeoValues(report: RunReport | null): RunReport | null {
  if (!report?.readable) return report;
  const strip = <T extends { source: string; value?: string | undefined }>(list: T[]): T[] =>
    list.map((e) => (e.source === "eeo" ? { ...e, value: undefined } : e));
  const v = report.view;
  return { ...report, view: { ...v, needsYou: strip(v.needsYou), ai: strip(v.ai), filled: strip(v.filled), autoAck: strip(v.autoAck), skipped: strip(v.skipped) } };
}

/**
 * `wanted` absent: the morning stack when something was parked last night, else oldest first.
 * `readyOnly`: just the forms where only Submit is left.
 */
export async function getBatch(db: Db, userId: string, keyring: EeoKeyring | null, now = new Date(), wanted?: BatchSort, { readyOnly = false }: { readyOnly?: boolean } = {}): Promise<Batch> {
  const { all: every, prepared, done } = await entries(db, userId, now);
  // Filtered before the limit below, and the total counts the same set.
  const all = readyOnly ? every.filter((e) => done.get(e.id) === 2) : every;
  const overnight = await getOvernightSettings(db, userId);
  const sort: BatchSort = wanted ?? (prepared.some((p) => isFromLastNight(overnight, p.preparedAt, now)) ? "morning" : "oldest");
  const ready = all.filter((e) => done.get(e.id) === 2).length;
  if (all.length === 0) return { cards: [], total: 0, ready, sort };

  const apps = await db
    .select({ id: applications.id, jobUrl: applications.jobUrl, key: applications.jobUrlNormalized })
    .from(applications)
    .where(and(eq(applications.userId, userId), inArray(applications.id, all.map((e) => e.id))));
  const postings = await db
    .select()
    .from(jobPostings)
    .where(inArray(jobPostings.urlNormalized, apps.map((a) => a.key)));
  const [criteria, profile] = postings.length > 0 ? await Promise.all([getJobSearches(db, userId), getFitProfile(db, userId, now)]) : [null, null];

  const estimates = await estimateByUrl(db, apps.map((a) => a.key), now);
  // Ranked before the limit, so the best cards are never cut off.
  const ranked = all.flatMap((entry) => {
    const app = apps.find((a) => a.id === entry.id);
    if (!app) return [];
    const copies = postings.filter((p) => p.urlNormalized === app.key);
    // Closed only when no copy of the posting is still open.
    const posting = copies.find((p) => p.closedAt === null) ?? copies[0];
    let fit: number | null = null;
    if (posting && criteria && profile) {
      const signals = jobSignalsSchema.safeParse(posting.signals);
      fit = bestScoreFit({ ...posting, signals: signals.success ? signals.data : null }, criteria, profile).score;
    }
    return [{ ...entry, app, fit, done: done.get(entry.id) ?? 0, urgency: estimates.get(app.key)?.urgency ?? null, posting: posting ? { postedAt: posting.postedAt, lastSeenAt: posting.lastSeenAt, closed: posting.closedAt !== null } : null }];
  });
  const shown = (sort === "morning" ? morningStack(ranked, now) : ranked).slice(0, BATCH_LIMIT);
  const tailored = await db
    .select({ applicationId: tailoredResumes.applicationId, status: tailoredResumes.status })
    .from(tailoredResumes)
    .where(and(eq(tailoredResumes.userId, userId), inArray(tailoredResumes.applicationId, shown.map((e) => e.id))))
    .orderBy(desc(tailoredResumes.createdAt));

  const cards: BatchCard[] = [];
  for (const { app, posting, fit, ...entry } of shown) {
    const summary = entry.kind === "waiting" ? await getOwnedLiveSummary(db, userId, entry.id) : null;
    cards.push({
      ...entry,
      postingClosed: posting?.closed ?? false,
      ats: URL.canParse(app.jobUrl) ? detectAts(new URL(app.jobUrl)) : null,
      fit,
      report: withoutEeoValues(await getRunReport(db, userId, entry.id, keyring)),
      tailored: tailored.find((t) => t.applicationId === entry.id)?.status ?? null,
      detail: summary?.humanActionDetail ?? null,
      prepared: prepared.find((p) => p.id === entry.id) ?? null,
    });
  }
  return { cards, total: all.length, ready, sort };
}
