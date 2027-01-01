/** Stores the SimplifyJobs list as postings under one shared pseudo-source. Shared public data; no user data. */
import { and, eq, inArray, isNotNull, isNull, ne, notInArray, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { jobMatches, jobPostings, jobSources } from "@/db/schema";
import { jobSignalsSchema } from "@/domain/job-signals";
import type { JobSourceAts } from "@/db/schema";
import { greenhouseJob, urlVariants, type SimplifyRow } from "@/domain/simplify-feed";

export const SIMPLIFY_SLUG = "simplify:new-grad";
const LABEL = "SimplifyJobs new-grad list";
/** How long ago a row with no date is assumed to have been listed when it is there at the first read. */
const UNDATED_AGE_MS = 48 * 60 * 60_000;

export interface SimplifySource {
  id: string;
  etag: string | null;
  failures: number;
  backoffUntil: Date | null;
  /** Null until the list has been read once. */
  lastSyncedAt: Date | null;
}

export async function ensureSimplifySource(db: Db): Promise<SimplifySource> {
  await db.insert(jobSources).values({ ats: "SIMPLIFY", slug: SIMPLIFY_SLUG, label: LABEL }).onConflictDoNothing({ target: [jobSources.ats, jobSources.slug] });
  const [row] = await db
    .select({ id: jobSources.id, etag: jobSources.feedEtag, failures: jobSources.feedFailures, backoffUntil: jobSources.feedBackoffUntil, lastSyncedAt: jobSources.lastSyncedAt })
    .from(jobSources)
    .where(and(eq(jobSources.ats, "SIMPLIFY"), eq(jobSources.slug, SIMPLIFY_SLUG)))
    .limit(1);
  if (!row) throw new Error("simplify source missing");
  return row;
}

export async function recordSimplifyFailure(db: Db, sourceId: string, code: string, failures: number, backoffUntil: Date, now: Date): Promise<void> {
  await db
    .update(jobSources)
    .set({ feedCheckedAt: now, feedFailures: failures, feedBackoffUntil: backoffUntil, lastErrorCode: code })
    .where(eq(jobSources.id, sourceId));
}

/** Unchanged list: its postings are still there, so the staleness sweep must not close them. */
export async function recordSimplifyUnchanged(db: Db, sourceId: string, now: Date): Promise<void> {
  await db.update(jobPostings).set({ lastSeenAt: now }).where(and(eq(jobPostings.sourceId, sourceId), isNull(jobPostings.closedAt)));
  await db.update(jobSources).set({ feedCheckedAt: now, feedFailures: 0, feedBackoffUntil: null, lastErrorCode: null }).where(eq(jobSources.id, sourceId));
}

export async function countListed(db: Db): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobPostings)
    .where(and(isNull(jobPostings.closedAt), isNotNull(jobPostings.simplifyListedAt)));
  return row?.n ?? 0;
}

const CHUNK = 300;
const chunks = <T>(items: readonly T[]) => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK));

/** Sources that are lists of other companies' roles. A company board's own copy always wins over theirs. */
export const LIST_SOURCES = ["SIMPLIFY", "THEIRSTACK"] as const;

export interface Twin {
  id: string;
  listedAt: Date | null;
  theirstackAt: Date | null;
}

/**
 * Open postings that are the same role as one of the URLs, keyed by the URL asked about. By default only company boards;
 * `excluded` names the sources that may not be the answer.
 */
export async function boardTwins(db: Db, urls: readonly string[], excluded: readonly JobSourceAts[] = LIST_SOURCES): Promise<Map<string, Twin>> {
  const out = new Map<string, Twin>();
  const asked = new Map(urls.flatMap((u) => urlVariants(u).map((v) => [v, u] as const)));
  const open = and(isNull(jobPostings.closedAt), notInArray(jobSources.ats, [...excluded]));
  const columns = { id: jobPostings.id, listedAt: jobPostings.simplifyListedAt, theirstackAt: jobPostings.theirstackListedAt, urlNormalized: jobPostings.urlNormalized };
  for (const part of chunks([...asked.keys()])) {
    const rows = await db.select(columns).from(jobPostings).innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
      .where(and(open, inArray(jobPostings.urlNormalized, part)));
    for (const r of rows) {
      const url = asked.get(r.urlNormalized);
      if (url) out.set(url, { id: r.id, listedAt: r.listedAt, theirstackAt: r.theirstackAt });
    }
  }
  // A Greenhouse board may publish its company-site address: match those by board and job id.
  const byId = new Map(urls.flatMap((u) => {
    const gh = out.has(u) ? null : greenhouseJob(u);
    return gh ? [[`${gh.board.toLowerCase()}/${gh.id}`, u] as const] : [];
  }));
  for (const part of chunks([...byId.keys()].map((k) => k.split("/")[1] ?? ""))) {
    const rows = await db.select({ ...columns, board: jobSources.slug, externalId: jobPostings.externalId }).from(jobPostings)
      .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
      .where(and(open, eq(jobSources.ats, "GREENHOUSE"), inArray(jobPostings.externalId, part)));
    for (const r of rows) {
      const url = byId.get(`${r.board.toLowerCase()}/${r.externalId}`);
      if (url) out.set(url, { id: r.id, listedAt: r.listedAt, theirstackAt: r.theirstackAt });
    }
  }
  return out;
}

/**
 * Another source now carries a role that a list added first: its posting takes over (tags and the user's matches), and
 * the list's copy is closed, so the role is never shown twice. `excluded` names the sources that may not take over.
 */
export async function mergeListTwins(db: Db, sourceId: string, excluded: readonly JobSourceAts[], now: Date): Promise<number> {
  const mine = await db
    .select({ id: jobPostings.id, url: jobPostings.urlNormalized, listedAt: jobPostings.simplifyListedAt, theirstackAt: jobPostings.theirstackListedAt })
    .from(jobPostings)
    .where(and(eq(jobPostings.sourceId, sourceId), isNull(jobPostings.closedAt)));
  const twins = await boardTwins(db, mine.map((m) => m.url), excluded);
  let merged = 0;
  for (const copy of mine) {
    const twin = twins.get(copy.url);
    if (!twin) continue;
    await db.transaction(async (tx) => {
      await tx.update(jobPostings)
        .set({ simplifyListedAt: copy.listedAt ?? twin.listedAt, theirstackListedAt: copy.theirstackAt ?? twin.theirstackAt })
        .where(eq(jobPostings.id, twin.id));
      // A user who only has the copy's match keeps it, on the board's posting; otherwise theirs there stands.
      const acted = await tx.select().from(jobMatches).where(eq(jobMatches.postingId, copy.id));
      for (const m of acted) {
        const [there] = await tx.select({ id: jobMatches.id, status: jobMatches.status }).from(jobMatches)
          .where(and(eq(jobMatches.userId, m.userId), eq(jobMatches.postingId, twin.id))).limit(1);
        if (there && (there.status !== "NEW" || m.status === "NEW")) continue;
        if (there) await tx.delete(jobMatches).where(eq(jobMatches.id, there.id));
        await tx.update(jobMatches).set({ postingId: twin.id }).where(eq(jobMatches.id, m.id));
      }
      await tx.update(jobPostings).set({ closedAt: now }).where(eq(jobPostings.id, copy.id));
    });
    merged += 1;
  }
  return merged;
}

export interface SimplifyStoreReport {
  added: number;
  closed: number;
}

/**
 * Writes one complete reading of the list. A role a company board already stores is only tagged; the rest become the
 * list's own postings. Anything no longer listed is closed (list postings) or untagged (board postings).
 */
export async function storeSimplifyList(db: Db, source: SimplifySource, rows: readonly SimplifyRow[], etag: string | null, now: Date): Promise<SimplifyStoreReport> {
  const first = source.lastSyncedAt === null;
  const listedAt = (r: SimplifyRow) => (first ? (r.postedAt ?? new Date(now.getTime() - UNDATED_AGE_MS)) : now);
  const signals = (r: SimplifyRow) => jobSignalsSchema.parse({ noSponsorship: r.noSponsorship, usCitizenOnly: r.usCitizenOnly, entryLevel: true, tech: [] });

  return db.transaction(async (tx) => {
    const report: SimplifyStoreReport = { added: 0, closed: 0 };
    const twins = await boardTwins(tx, rows.map((r) => r.urlNormalized));
    const own = await tx
      .select({ externalId: jobPostings.externalId, closedAt: jobPostings.closedAt })
      .from(jobPostings)
      .where(eq(jobPostings.sourceId, source.id));
    const ownOpen = new Set(own.filter((p) => p.closedAt === null).map((p) => p.externalId));
    const ownIds = new Set(own.map((p) => p.externalId));
    const tagged: string[] = [];
    const listed: SimplifyRow[] = [];
    for (const row of rows) {
      const twin = twins.get(row.urlNormalized);
      // A copy of ours that is still open is merged below, keeping when it was first listed.
      if (twin && !ownOpen.has(row.urlNormalized)) {
        tagged.push(twin.id);
        if (!twin.listedAt) {
          await tx.update(jobPostings).set({ simplifyListedAt: listedAt(row) }).where(eq(jobPostings.id, twin.id));
          report.added += 1;
        }
        continue;
      }
      if (twin) tagged.push(twin.id);
      listed.push(row);
    }

    for (const part of chunks(listed)) {
      await tx
        .insert(jobPostings)
        .values(part.map((r) => ({
          sourceId: source.id, externalId: r.urlNormalized, company: r.company, title: r.title, location: r.location,
          url: r.url, urlNormalized: r.urlNormalized, signals: signals(r), postedAt: r.postedAt,
          simplifyListedAt: listedAt(r), firstSeenAt: now, lastSeenAt: now,
        })))
        .onConflictDoUpdate({
          target: [jobPostings.sourceId, jobPostings.externalId],
          // postedAt and simplifyListedAt keep their first values: the list only gives an age.
          set: {
            company: sql`excluded.company`, title: sql`excluded.title`, location: sql`excluded.location`,
            signals: sql`excluded.signals`, lastSeenAt: sql`excluded.last_seen_at`, closedAt: sql`null`,
          },
        });
    }
    report.added += listed.filter((r) => !ownIds.has(r.urlNormalized)).length;

    const keep = new Set(listed.map((r) => r.urlNormalized));
    const gone = [...ownOpen].filter((id) => !keep.has(id));
    for (const part of chunks(gone)) {
      await tx.update(jobPostings).set({ closedAt: now }).where(and(eq(jobPostings.sourceId, source.id), inArray(jobPostings.externalId, part)));
    }
    report.closed = gone.length;
    await tx.update(jobPostings).set({ simplifyListedAt: null }).where(and(
      ne(jobPostings.sourceId, source.id),
      isNotNull(jobPostings.simplifyListedAt),
      tagged.length > 0 ? notInArray(jobPostings.id, tagged) : undefined,
    ));

    await tx
      .update(jobSources)
      .set({
        lastSyncedAt: now, feedCheckedAt: now, feedEtag: etag, feedFailures: 0, feedBackoffUntil: null,
        lastErrorCode: null, openJobCount: listed.length,
      })
      .where(eq(jobSources.id, source.id));
    return report;
  });
}
