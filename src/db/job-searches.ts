/** The user's saved searches (up to five). Owner-scoped. Their matches are the union (db/jobs.ts). */
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/application-transitions";
import { jobSearches, users } from "@/db/schema";
import { DEFAULT_JOB_CRITERIA, jobCriteriaSchema, type JobCriteria } from "@/db/types";

export const MAX_SEARCHES = 5;
export const SEARCH_NAME_MAX = 40;

export interface SavedSearch {
  id: string;
  name: string;
  criteria: JobCriteria;
}

/** Oldest first: the first is the one whose words build the search links. */
export async function listSearches(db: Db, userId: string): Promise<SavedSearch[]> {
  const rows = await db
    .select({ id: jobSearches.id, name: jobSearches.name, criteria: jobSearches.criteria })
    .from(jobSearches)
    .where(eq(jobSearches.userId, userId))
    .orderBy(asc(jobSearches.createdAt), asc(jobSearches.id));
  return rows.map((r) => {
    const parsed = jobCriteriaSchema.safeParse(r.criteria);
    return { id: r.id, name: r.name, criteria: parsed.success ? parsed.data : DEFAULT_JOB_CRITERIA };
  });
}

/** What to match against: every saved search, or the defaults when none is saved. */
export async function getJobSearches(db: Db, userId: string): Promise<JobCriteria[]> {
  const saved = await listSearches(db, userId);
  return saved.length > 0 ? saved.map((s) => s.criteria) : [DEFAULT_JOB_CRITERIA];
}

const nameSchema = z.string().trim().min(1, "Give the search a name.").max(SEARCH_NAME_MAX, `Keep the name under ${SEARCH_NAME_MAX} characters.`);

export type SaveSearchResult = { ok: true; id: string } | { ok: false; error: string };

/** With an id: changes that search. Without: adds one. */
export async function saveSearch(db: Db, userId: string, input: { id?: string; name: string; criteria: unknown }): Promise<SaveSearchResult> {
  const name = nameSchema.safeParse(input.name);
  if (!name.success) return { ok: false, error: name.error.issues[0]?.message ?? "Invalid name." };
  const criteria = jobCriteriaSchema.parse(input.criteria);
  return db.transaction(async (tx): Promise<SaveSearchResult> => {
    // Locked, so two tabs cannot pass the limit or take one name together.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const have = await listSearches(tx, userId);
    if (have.some((s) => s.id !== input.id && s.name.toLowerCase() === name.data.toLowerCase())) return { ok: false, error: "You already have a search with that name." };
    if (input.id) {
      const rows = await tx
        .update(jobSearches)
        .set({ name: name.data, criteria, updatedAt: new Date() })
        .where(and(eq(jobSearches.id, input.id), eq(jobSearches.userId, userId)))
        .returning({ id: jobSearches.id });
      return rows[0] ? { ok: true, id: rows[0].id } : { ok: false, error: "Search not found." };
    }
    if (have.length >= MAX_SEARCHES) return { ok: false, error: `You can keep ${MAX_SEARCHES} searches.` };
    const [row] = await tx.insert(jobSearches).values({ userId, name: name.data, criteria }).returning({ id: jobSearches.id });
    return { ok: true, id: row!.id };
  });
}

/** Never the last one: that would silently bring the defaults back. */
export async function deleteSearch(db: Db, userId: string, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const have = await listSearches(tx, userId);
    if (have.length < 2 || !have.some((s) => s.id === id)) return false;
    await tx.delete(jobSearches).where(and(eq(jobSearches.id, id), eq(jobSearches.userId, userId)));
    return true;
  });
}
