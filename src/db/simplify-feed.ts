/** Stores the GitHub job lists as postings, each under its own shared pseudo-source. Shared public data; no user data. */
import { and, eq, gte, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { jobMatches, jobPostings, jobSources } from "@/db/schema";
import { jobSignalsSchema } from "@/domain/job-signals";
import type { JobSourceAts } from "@/db/schema";
import { GITHUB_LISTS, type GithubList } from "@/domain/github-lists";
import { greenhouseJob, jobKey, jobKeyPrefix, urlVariants, type SimplifyRow } from "@/domain/simplify-feed";

export const SIMPLIFY_SLUG = "simplify:new-grad";
const LABEL = "SimplifyJobs new-grad list";
/** How long ago a row with no date is assumed to have been listed when it is there at the first read. */
const UNDATED_AGE_MS = 48 * 60 * 60_000;

export interface ListSource {
  id: string;
  etag: string | null;
  failures: number;
  backoffUntil: Date | null;
  /** Null until the list has been read once. */
  lastSyncedAt: Date | null;
  /** Rows in the last reading. */
  openJobCount: number;
}

async function ensureListSource(db: Db, ats: "SIMPLIFY" | "GITHUB", slug: string, label: string): Promise<ListSource> {
  await db.insert(jobSources).values({ ats, slug, label }).onConflictDoNothing({ target: [jobSources.ats, jobSources.slug] });
  const [row] = await db
    .select({ id: jobSources.id, etag: jobSources.feedEtag, failures: jobSources.feedFailures, backoffUntil: jobSources.feedBackoffUntil, lastSyncedAt: jobSources.lastSyncedAt, openJobCount: jobSources.openJobCount })
    .from(jobSources)
    .where(and(eq(jobSources.ats, ats), eq(jobSources.slug, slug)))
    .limit(1);
  if (!row) throw new Error("list source missing");
  return { ...row, openJobCount: row.openJobCount ?? 0 };
}

export const ensureSimplifySource = (db: Db) => ensureListSource(db, "SIMPLIFY", SIMPLIFY_SLUG, LABEL);
export const githubSlug = (key: string) => `github:${key}`;
export const ensureGithubSource = (db: Db, list: GithubList) => ensureListSource(db, "GITHUB", githubSlug(list.key), `${list.name} list`);

export async function recordListFailure(db: Db, sourceId: string, code: string, failures: number, backoffUntil: Date, now: Date): Promise<void> {
  await db
    .update(jobSources)
    .set({ feedCheckedAt: now, feedFailures: failures, feedBackoffUntil: backoffUntil, lastErrorCode: code })
    .where(eq(jobSources.id, sourceId));
}

/** Unchanged list: what the last reading held is still there, so the staleness sweep must not close it. */
export async function recordListUnchanged(db: Db, source: ListSource, now: Date): Promise<void> {
  await db.update(jobPostings).set({ lastSeenAt: now }).where(and(
    eq(jobPostings.sourceId, source.id), isNull(jobPostings.closedAt),
    source.lastSyncedAt ? gte(jobPostings.lastSeenAt, source.lastSyncedAt) : undefined,
  ));
  await db.update(jobSources).set({ feedCheckedAt: now, feedFailures: 0, feedBackoffUntil: null, lastErrorCode: null }).where(eq(jobSources.id, source.id));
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
export const LIST_SOURCES = ["SIMPLIFY", "THEIRSTACK", "GITHUB"] as const;
const isList = (ats: JobSourceAts) => (LIST_SOURCES as readonly JobSourceAts[]).includes(ats);

export interface Twin {
  id: string;
  listedAt: Date | null;
  theirstackAt: Date | null;
  githubAt: Date | null;
  githubLists: string[];
}

const twinColumns = {
  id: jobPostings.id, listedAt: jobPostings.simplifyListedAt, theirstackAt: jobPostings.theirstackListedAt,
  githubAt: jobPostings.githubListedAt, githubLists: jobPostings.githubLists,
};

/**
 * Open postings that are the same role as one of the URLs, keyed by the URL asked about. By default only company boards;
 * `excluded` names the sources that may not be the answer, and `exceptSources` single sources. A board's posting is
 * preferred to a list's.
 */
export async function boardTwins(
  db: Db,
  urls: readonly string[],
  excluded: readonly JobSourceAts[] = LIST_SOURCES,
  exceptSources: readonly string[] = [],
): Promise<Map<string, Twin>> {
  const out = new Map<string, Twin>();
  const fromList = new Set<string>();
  const asked = new Map(urls.flatMap((u) => urlVariants(u).map((v) => [v, u] as const)));
  const open = and(
    isNull(jobPostings.closedAt),
    excluded.length > 0 ? notInArray(jobSources.ats, [...excluded]) : undefined,
    exceptSources.length > 0 ? notInArray(jobSources.id, [...exceptSources]) : undefined,
  );
  const columns = { ...twinColumns, urlNormalized: jobPostings.urlNormalized, ats: jobSources.ats };
  const put = (url: string, { ats, urlNormalized, ...twin }: Twin & { ats: JobSourceAts; urlNormalized: string }) => {
    void urlNormalized;
    if (out.has(url) && isList(ats)) return;
    out.set(url, twin);
    if (isList(ats)) fromList.add(url);
    else fromList.delete(url);
  };
  for (const part of chunks([...asked.keys()])) {
    const rows = await db.select(columns).from(jobPostings).innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
      .where(and(open, inArray(jobPostings.urlNormalized, part)));
    for (const r of rows) {
      const url = asked.get(r.urlNormalized);
      if (url) put(url, r);
    }
  }
  // Some sites give one job several addresses: compare the rest of those by what identifies the job.
  const loose = new Map(urls.flatMap((u) => (jobKeyPrefix(u) && (!out.has(u) || fromList.has(u)) ? [[jobKey(u), u] as const] : [])));
  const prefixes = [...new Set([...loose.values()].map((u) => jobKeyPrefix(u) ?? ""))];
  for (const part of chunks(prefixes)) {
    const rows = await db.select(columns).from(jobPostings).innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
      .where(and(open, or(...part.map((p) => sql`starts_with(lower(${jobPostings.urlNormalized}), ${p.toLowerCase()})`))));
    for (const r of rows) {
      const url = loose.get(jobKey(r.urlNormalized));
      if (url) put(url, r);
    }
  }
  // A Greenhouse board may publish its company-site address: match those by board and job id.
  const byId = new Map(urls.flatMap((u) => {
    const gh = out.has(u) && !fromList.has(u) ? null : greenhouseJob(u);
    return gh ? [[`${gh.board.toLowerCase()}/${gh.id}`, u] as const] : [];
  }));
  for (const part of chunks([...byId.keys()].map((k) => k.split("/")[1] ?? ""))) {
    const rows = await db.select({ ...columns, board: jobSources.slug, externalId: jobPostings.externalId }).from(jobPostings)
      .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
      .where(and(open, eq(jobSources.ats, "GREENHOUSE"), inArray(jobPostings.externalId, part)));
    for (const { board, externalId, ...r } of rows) {
      const url = byId.get(`${board.toLowerCase()}/${externalId}`);
      if (url) put(url, r);
    }
  }
  return out;
}

/**
 * Another source now carries a role that a list added first: its posting takes over (tags and the user's matches), and
 * the list's copy is closed, so the role is never shown twice. `excluded` and `exceptSources` may not take over.
 */
export async function mergeListTwins(
  db: Db,
  sourceId: string,
  excluded: readonly JobSourceAts[],
  now: Date,
  exceptSources: readonly string[] = [],
): Promise<number> {
  const mine = await db
    .select({ ...twinColumns, url: jobPostings.urlNormalized })
    .from(jobPostings)
    .where(and(eq(jobPostings.sourceId, sourceId), isNull(jobPostings.closedAt)));
  const twins = await boardTwins(db, mine.map((m) => m.url), excluded, [sourceId, ...exceptSources]);
  let merged = 0;
  for (const copy of mine) {
    const twin = twins.get(copy.url);
    if (!twin) continue;
    await db.transaction(async (tx) => {
      await tx.update(jobPostings)
        .set({
          simplifyListedAt: copy.listedAt ?? twin.listedAt,
          theirstackListedAt: copy.theirstackAt ?? twin.theirstackAt,
          githubListedAt: copy.githubAt ?? twin.githubAt,
          githubLists: [...new Set([...twin.githubLists, ...copy.githubLists])],
        })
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

/** Every list's copy hands over to whatever ranks above it: a company board, SimplifyJobs, then GITHUB_LISTS in order. */
export async function mergeAllListTwins(db: Db, now: Date): Promise<void> {
  const rows = await db.select({ id: jobSources.id, ats: jobSources.ats, slug: jobSources.slug }).from(jobSources)
    .where(inArray(jobSources.ats, ["SIMPLIFY", "GITHUB"]));
  const simplify = rows.find((r) => r.ats === "SIMPLIFY");
  if (simplify) await mergeListTwins(db, simplify.id, LIST_SOURCES, now);
  const github = GITHUB_LISTS.flatMap((l) => rows.find((r) => r.slug === githubSlug(l.key))?.id ?? []);
  for (const [i, id] of github.entries()) await mergeListTwins(db, id, ["THEIRSTACK"], now, github.slice(i + 1));
}

export interface ListStoreReport {
  added: number;
  closed: number;
}

/** What one list does with its rows. */
interface ListRules {
  /** Sources whose posting is not "already known" to this list. */
  excluded: readonly JobSourceAts[];
  exceptSources: readonly string[];
  entryLevel: boolean;
  closeGone: boolean;
  /** Columns of a posting this list creates. */
  ownColumns: (row: SimplifyRow, listedAt: Date) => Partial<typeof jobPostings.$inferInsert>;
  /** Marks another source's posting as listed here. True when that is news. */
  tag: (tx: Db, twin: Twin, row: SimplifyRow, listedAt: Date) => Promise<boolean>;
  untag: (tx: Db, keep: readonly string[]) => Promise<void>;
}

const notKept = (keep: readonly string[]) => (keep.length > 0 ? notInArray(jobPostings.id, [...keep]) : undefined);
const undated = (row: SimplifyRow, now: Date) => row.postedAt ?? new Date(now.getTime() - UNDATED_AGE_MS);

/**
 * Writes one complete reading of a list. A role another source already stores is only tagged; the rest become the
 * list's own postings.
 */
async function storeList(db: Db, source: ListSource, rows: readonly SimplifyRow[], etag: string | null, now: Date, rules: ListRules): Promise<ListStoreReport> {
  const first = source.lastSyncedAt === null;
  const listedAt = (r: SimplifyRow) => (first ? undated(r, now) : now);
  const signals = (r: SimplifyRow) => jobSignalsSchema.parse({ noSponsorship: r.noSponsorship, usCitizenOnly: r.usCitizenOnly, entryLevel: rules.entryLevel, tech: [] });

  return db.transaction(async (tx) => {
    const report: ListStoreReport = { added: 0, closed: 0 };
    const twins = await boardTwins(tx, rows.map((r) => r.urlNormalized), rules.excluded, rules.exceptSources);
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
      // A copy of ours that is still open is merged afterwards, keeping when it was first listed.
      if (twin && !ownOpen.has(row.urlNormalized)) {
        tagged.push(twin.id);
        if (await rules.tag(tx, twin, row, listedAt(row))) report.added += 1;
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
          ...rules.ownColumns(r, listedAt(r)), firstSeenAt: now, lastSeenAt: now,
        })))
        .onConflictDoUpdate({
          target: [jobPostings.sourceId, jobPostings.externalId],
          // postedAt and when it was listed keep their first values: the list only gives an age.
          set: {
            company: sql`excluded.company`, title: sql`excluded.title`, location: sql`excluded.location`,
            signals: sql`excluded.signals`, lastSeenAt: sql`excluded.last_seen_at`, closedAt: sql`null`,
          },
        });
    }
    report.added += listed.filter((r) => !ownIds.has(r.urlNormalized)).length;

    if (rules.closeGone) {
      const keep = new Set(listed.map((r) => r.urlNormalized));
      const gone = [...ownOpen].filter((id) => !keep.has(id));
      for (const part of chunks(gone)) {
        await tx.update(jobPostings).set({ closedAt: now }).where(and(eq(jobPostings.sourceId, source.id), inArray(jobPostings.externalId, part)));
      }
      report.closed = gone.length;
    }
    await rules.untag(tx, tagged);

    await tx
      .update(jobSources)
      .set({
        lastSyncedAt: now, feedCheckedAt: now, feedEtag: etag, feedFailures: 0, feedBackoffUntil: null,
        lastErrorCode: null, openJobCount: rows.length,
      })
      .where(eq(jobSources.id, source.id));
    return report;
  });
}

export function storeSimplifyList(db: Db, source: ListSource, rows: readonly SimplifyRow[], etag: string | null, now: Date): Promise<ListStoreReport> {
  return storeList(db, source, rows, etag, now, {
    excluded: LIST_SOURCES,
    exceptSources: [],
    entryLevel: true,
    closeGone: true,
    ownColumns: (_row, listedAt) => ({ simplifyListedAt: listedAt }),
    tag: async (tx, twin, _row, listedAt) => {
      if (twin.listedAt) return false;
      await tx.update(jobPostings).set({ simplifyListedAt: listedAt }).where(eq(jobPostings.id, twin.id));
      return true;
    },
    untag: async (tx, keep) => {
      await tx.update(jobPostings).set({ simplifyListedAt: null })
        .where(and(ne(jobPostings.sourceId, source.id), isNotNull(jobPostings.simplifyListedAt), notKept(keep)));
    },
  });
}

/** `lower` are the sources of the lists ranked after this one: their copies are not "already known" to it. */
export function storeGithubList(
  db: Db,
  list: GithubList,
  source: ListSource,
  lower: readonly string[],
  rows: readonly SimplifyRow[],
  etag: string | null,
  now: Date,
): Promise<ListStoreReport> {
  const carries = sql`${list.key} = any(${jobPostings.githubLists})`;
  return storeList(db, source, rows, etag, now, {
    excluded: ["THEIRSTACK"],
    exceptSources: [source.id, ...lower],
    // These lists also hold level II and unlevelled roles, so being on one says nothing about the level.
    entryLevel: false,
    closeGone: list.leavingMeansClosed,
    ownColumns: (_row, listedAt) => ({ githubListedAt: listedAt, githubLists: [list.key] }),
    // A role ApplyOS already has is not news because one more list names it: it counts from the list's posted date.
    tag: async (tx, twin, row) => {
      if (twin.githubLists.includes(list.key)) return false;
      await tx.update(jobPostings)
        .set({ githubLists: [...twin.githubLists, list.key], githubListedAt: twin.githubAt ?? undated(row, now) })
        .where(eq(jobPostings.id, twin.id));
      return false;
    },
    untag: async (tx, keep) => {
      const where = and(ne(jobPostings.sourceId, source.id), carries, notKept(keep));
      await tx.update(jobPostings).set({
        githubListedAt: sql`case when cardinality(array_remove(${jobPostings.githubLists}, ${list.key})) = 0 then null else ${jobPostings.githubListedAt} end`,
        githubLists: sql`array_remove(${jobPostings.githubLists}, ${list.key})`,
      }).where(where);
    },
  });
}
