/** A user's watched companies. Every read and write of job_watch_companies is scoped by userId. */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { countJobSources, ensureStarterSources, MAX_JOB_SOURCES } from "@/db/jobs";
import { jobSources, jobWatchCompanies, userSettings } from "@/db/schema";
import type { DiscoveredBoard } from "@/domain/feed-discovery";
import { isWatchAts, parseWatchInput, type WatchAts } from "@/domain/watch-url";
import { WATCHLIST_SEED, type SeedCompany } from "@/domain/watchlist-seed";

export const MAX_WATCHED = 200;
export const MAX_PENDING_SUGGESTIONS = 30;

/**
 * Postings hang off the shared job_sources row, so a watched board needs one. Returns false when the shared list is
 * full. `revive` (a user asking for this board) switches a failed source back on and clears its backoff.
 */
async function ensureSource(db: Db, ats: WatchAts, token: string, name: string, revive: boolean): Promise<boolean> {
  const where = and(eq(jobSources.ats, ats), eq(jobSources.slug, token));
  const [existing] = await db.select({ id: jobSources.id }).from(jobSources).where(where).limit(1);
  if (existing) {
    if (revive) {
      await db.update(jobSources).set({ enabled: true, consecutiveFailures: 0, feedFailures: 0, feedBackoffUntil: null, feedEtag: null, feedLastModified: null }).where(where);
    }
    return true;
  }
  if ((await countJobSources(db)) >= MAX_JOB_SOURCES) return false;
  await db.insert(jobSources).values({ ats, slug: token, label: name }).onConflictDoNothing({ target: [jobSources.ats, jobSources.slug] });
  return true;
}

/** Once per user, so removed companies stay removed. */
export async function ensureWatchlistSeeded(db: Db, userId: string, now: Date, seed: readonly SeedCompany[] = WATCHLIST_SEED): Promise<boolean> {
  const [done] = await db.select({ at: userSettings.watchlistSeededAt }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  if (done?.at) return false;
  await ensureStarterSources(db);
  return db.transaction(async (tx) => {
    const claimed = await tx
      .insert(userSettings)
      .values({ userId, watchlistSeededAt: now })
      .onConflictDoUpdate({ target: userSettings.userId, set: { watchlistSeededAt: now }, setWhere: isNull(userSettings.watchlistSeededAt) })
      .returning({ userId: userSettings.userId });
    if (claimed.length === 0) return false;
    for (const c of seed) {
      if (!(await ensureSource(tx, c.ats, c.token, c.name, false))) continue;
      await tx.insert(jobWatchCompanies).values({ userId, ats: c.ats, token: c.token, name: c.name, addedVia: "seed" }).onConflictDoNothing();
    }
    return true;
  });
}

export type AddWatchResult = { kind: "added"; name: string } | { kind: "invalid"; error: string } | { kind: "limit" };

export async function addWatchCompany(db: Db, userId: string, input: string): Promise<AddWatchResult> {
  const parsed = parseWatchInput(input);
  if (!parsed.ok) return { kind: "invalid", error: parsed.error };
  const { ats, token } = parsed;
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobWatchCompanies)
    .where(and(eq(jobWatchCompanies.userId, userId), isNull(jobWatchCompanies.removedAt), eq(jobWatchCompanies.suggested, false)));
  if ((n ?? 0) >= MAX_WATCHED) return { kind: "limit" };
  await ensureStarterSources(db);
  if (!(await ensureSource(db, ats, token, token, true))) return { kind: "limit" };
  await db
    .insert(jobWatchCompanies)
    .values({ userId, ats, token, name: token, addedVia: "manual" })
    .onConflictDoUpdate({
      target: [jobWatchCompanies.userId, jobWatchCompanies.ats, jobWatchCompanies.token],
      set: { enabled: true, suggested: false, removedAt: null, updatedAt: new Date() },
    });
  return { kind: "added", name: token };
}

export async function listWatchCompanies(db: Db, userId: string) {
  return db
    .select({
      id: jobWatchCompanies.id, ats: jobWatchCompanies.ats, token: jobWatchCompanies.token, name: jobWatchCompanies.name,
      enabled: jobWatchCompanies.enabled, addedVia: jobWatchCompanies.addedVia, suggested: jobWatchCompanies.suggested,
      lastCheckedAt: jobWatchCompanies.lastCheckedAt, lastStatus: jobWatchCompanies.lastStatus,
    })
    .from(jobWatchCompanies)
    .where(and(eq(jobWatchCompanies.userId, userId), isNull(jobWatchCompanies.removedAt)))
    .orderBy(asc(sql`lower(${jobWatchCompanies.name})`));
}

const owned = (userId: string, id: string) => and(eq(jobWatchCompanies.userId, userId), eq(jobWatchCompanies.id, id));

export async function setWatchEnabled(db: Db, userId: string, id: string, enabled: boolean): Promise<void> {
  await db.update(jobWatchCompanies).set({ enabled, updatedAt: new Date() }).where(and(owned(userId, id), eq(jobWatchCompanies.suggested, false)));
}

export async function removeWatchCompany(db: Db, userId: string, id: string, now = new Date()): Promise<void> {
  await db.update(jobWatchCompanies).set({ removedAt: now, enabled: false, updatedAt: now }).where(owned(userId, id));
}

export type MoveResult = "moved" | "already_watched" | "not_found" | "full";

/**
 * Points a watch whose board is gone at the board found for it. The old board stays on record as removed, so seeding
 * and discovery never bring it back.
 */
export async function moveWatchToBoard(db: Db, userId: string, id: string, board: { ats: WatchAts; token: string }, publishedName?: string): Promise<MoveResult> {
  return db.transaction(async (tx): Promise<MoveResult> => {
    const [row] = await tx.select().from(jobWatchCompanies).where(and(owned(userId, id), isNull(jobWatchCompanies.removedAt))).for("update");
    if (!row) return "not_found";
    const name = publishedName ?? (row.name === row.token ? board.token : row.name);
    if (!(await ensureSource(tx, board.ats, board.token, name, true))) return "full";
    const [other] = await tx
      .select({ id: jobWatchCompanies.id, suggested: jobWatchCompanies.suggested, removedAt: jobWatchCompanies.removedAt })
      .from(jobWatchCompanies)
      .where(and(eq(jobWatchCompanies.userId, userId), eq(jobWatchCompanies.ats, board.ats), eq(jobWatchCompanies.token, board.token)));
    if (other && other.id !== row.id) {
      if (!other.removedAt && !other.suggested) {
        await removeWatchCompany(tx, userId, row.id);
        return "already_watched";
      }
      await tx.delete(jobWatchCompanies).where(owned(userId, other.id));
    }
    const now = new Date();
    await tx
      .update(jobWatchCompanies)
      .set({ ats: board.ats, token: board.token, name, enabled: true, suggested: false, lastStatus: null, lastCheckedAt: null, updatedAt: now })
      .where(owned(userId, row.id));
    await tx
      .insert(jobWatchCompanies)
      .values({ userId, ats: row.ats, token: row.token, name: row.name, addedVia: row.addedVia, enabled: false, removedAt: now })
      .onConflictDoNothing();
    return "moved";
  });
}

export async function acceptSuggestion(db: Db, userId: string, id: string): Promise<boolean> {
  const [row] = await db
    .select({ ats: jobWatchCompanies.ats, token: jobWatchCompanies.token, name: jobWatchCompanies.name })
    .from(jobWatchCompanies)
    .where(and(owned(userId, id), eq(jobWatchCompanies.suggested, true), isNull(jobWatchCompanies.removedAt)))
    .limit(1);
  if (!row || !isWatchAts(row.ats) || !(await ensureSource(db, row.ats, row.token, row.name, true))) return false;
  await db.update(jobWatchCompanies).set({ suggested: false, enabled: true, updatedAt: new Date() }).where(owned(userId, id));
  return true;
}

/** Adds discovered boards as suggestions the user can accept. Known (or removed) ones are skipped. */
export async function suggestCompanies(db: Db, userId: string, boards: readonly DiscoveredBoard[]): Promise<number> {
  const known = await db
    .select({ ats: jobWatchCompanies.ats, token: jobWatchCompanies.token, suggested: jobWatchCompanies.suggested, removedAt: jobWatchCompanies.removedAt })
    .from(jobWatchCompanies)
    .where(eq(jobWatchCompanies.userId, userId));
  const have = new Set(known.map((k) => `${k.ats}:${k.token.toLowerCase()}`));
  const room = MAX_PENDING_SUGGESTIONS - known.filter((k) => k.suggested && !k.removedAt).length;
  const fresh = boards.filter((b) => !have.has(`${b.ats}:${b.token.toLowerCase()}`)).slice(0, Math.max(0, room));
  if (fresh.length > 0) {
    await db
      .insert(jobWatchCompanies)
      .values(fresh.map((b) => ({ userId, ats: b.ats, token: b.token, name: b.name ?? b.token, addedVia: "discovered" as const, suggested: true, enabled: false })))
      .onConflictDoNothing();
  }
  return fresh.length;
}
