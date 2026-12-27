import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, learnedAnswers } from "@/db/schema";
import {
  exactOptionIndex,
  isLearnableQuestion,
  learnableValues,
  learnedKindSchema,
  learnedOptionsSchema,
  learnedValueSchema,
  MAX_LEARNED_OPTIONS_SEEN,
  type CapturedAnswer,
  type LearnedAnswer,
  type LearnedKind,
} from "@/domain/learned-answers";
import { normalizeLabel } from "@/domain/form-field-mapping";

/** Every function is scoped by `userId`. */

/** Upserts (the latest answer wins). Sensitive questions are refused again here. Returns how many were written. */
export async function saveLearnedAnswers(db: Db, userId: string, applicationId: string, captured: readonly CapturedAnswer[]): Promise<number> {
  const [owned] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!owned) return 0;
  let saved = 0;
  for (const c of captured) {
    const values = learnableValues(c.values, c.kind);
    if (!values || !isLearnableQuestion({ label: c.label, kind: c.kind, options: c.optionsSeen })) continue;
    const answer = learnedValueSchema.parse({ values });
    const optionsSeen = c.optionsSeen ? learnedOptionsSchema.parse(c.optionsSeen) : null;
    await db
      .insert(learnedAnswers)
      .values({ userId, label: c.label, labelKey: normalizeLabel(c.label), kind: c.kind, answer, optionsSeen, sourceApplicationId: applicationId })
      .onConflictDoUpdate({
        target: [learnedAnswers.userId, learnedAnswers.labelKey, learnedAnswers.kind],
        set: { label: c.label, answer, optionsSeen, sourceApplicationId: applicationId, updatedAt: new Date() },
      });
    saved += 1;
  }
  return saved;
}

export interface SavedAnswerRow extends LearnedAnswer {
  label: string;
  optionsSeen: string[];
  timesUsed: number;
  /** The employer of the application it was typed on, when that is still known. */
  company?: string | null | undefined;
}

/** Newest first. Rows that no longer validate are skipped. */
export async function listLearnedAnswers(db: Db, userId: string): Promise<SavedAnswerRow[]> {
  const rows = await db
    .select({ ...getTableColumns(learnedAnswers), company: applications.company })
    .from(learnedAnswers)
    .leftJoin(applications, and(eq(applications.id, learnedAnswers.sourceApplicationId), eq(applications.userId, learnedAnswers.userId)))
    .where(eq(learnedAnswers.userId, userId))
    .orderBy(desc(learnedAnswers.updatedAt))
    .limit(500);
  return rows.flatMap((r) => {
    const kind = learnedKindSchema.safeParse(r.kind);
    const answer = learnedValueSchema.safeParse(r.answer);
    const options = learnedOptionsSchema.safeParse(r.optionsSeen ?? []);
    if (!kind.success || !answer.success) return [];
    return [{
      id: r.id, label: r.label, labelKey: r.labelKey, kind: kind.data, values: answer.data.values,
      optionsSeen: options.success ? options.data : [], timesUsed: r.timesUsed, updatedAt: r.updatedAt, company: r.company,
    }];
  });
}

/**
 * The user's own edit. With a complete option list (fewer than the cap were seen) every value must be one of them.
 * False when the row is not this user's or the value cannot be saved.
 */
export async function updateLearnedAnswer(db: Db, userId: string, id: string, values: readonly string[]): Promise<boolean> {
  const mine = and(eq(learnedAnswers.id, id), eq(learnedAnswers.userId, userId));
  const [row] = await db.select({ kind: learnedAnswers.kind, optionsSeen: learnedAnswers.optionsSeen }).from(learnedAnswers).where(mine);
  if (!row) return false;
  const kind: LearnedKind | undefined = learnedKindSchema.safeParse(row.kind).data;
  const clean = kind ? learnableValues(values, kind) : null;
  if (!clean || (kind !== "checkboxes" && kind !== "combobox" && clean.length !== 1)) return false;
  const options = row.optionsSeen ?? [];
  if (options.length > 0 && options.length < MAX_LEARNED_OPTIONS_SEEN && clean.some((v) => exactOptionIndex(options, v) === null)) return false;
  await db.update(learnedAnswers).set({ answer: { values: clean }, updatedAt: new Date() }).where(mine);
  return true;
}

export async function deleteLearnedAnswer(db: Db, userId: string, id: string): Promise<boolean> {
  const gone = await db
    .delete(learnedAnswers)
    .where(and(eq(learnedAnswers.id, id), eq(learnedAnswers.userId, userId)))
    .returning({ id: learnedAnswers.id });
  return gone.length > 0;
}

export async function markLearnedAnswerUsed(db: Db, userId: string, id: string): Promise<void> {
  await db
    .update(learnedAnswers)
    // Using an answer is not editing it.
    .set({ timesUsed: sql`${learnedAnswers.timesUsed} + 1`, updatedAt: sql`${learnedAnswers.updatedAt}` })
    .where(and(eq(learnedAnswers.id, id), eq(learnedAnswers.userId, userId)));
}
