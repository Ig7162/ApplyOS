/** The user's question bank. Every function is scoped by `userId`, except the retention delete. */
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { questionBank } from "@/db/schema";
import { BANK_MAX_PER_USER, BANK_RETENTION_DAYS, INTENT_CATALOG, type BankQuestion } from "@/domain/question-bank";
import type { QuestionIntent } from "@/domain/question-intent";

export interface BankWrite extends BankQuestion {
  catalogId: string | null;
  intent: string | null;
  /** First time on this run: counts towards "times seen". */
  counted: boolean;
}

export async function recordQuestions(db: Db, userId: string, site: { ats: string; host: string }, rows: readonly BankWrite[], now = new Date()): Promise<void> {
  if (rows.length === 0) return;
  const unlinked = await listUnlinkedLabels(db, userId);
  for (const row of rows) {
    const notSame = unlinked.has(row.labelKey);
    const intent = notSame ? null : row.intent;
    const catalogId = notSame ? null : (row.catalogId ?? (intent ? (INTENT_CATALOG[intent as QuestionIntent] ?? null) : null));
    const where = and(eq(questionBank.userId, userId), eq(questionBank.labelKey, row.labelKey), eq(questionBank.kind, row.kind), eq(questionBank.host, site.host));
    const [existing] = await db.select({ id: questionBank.id, times: questionBank.timesSeen, intent: questionBank.intent, options: questionBank.options }).from(questionBank).where(where).limit(1);
    if (existing) {
      await db
        .update(questionBank)
        .set({
          outcome: row.outcome, catalogId, intent: notSame ? null : (intent ?? existing.intent), notSame,
          options: row.options.length > 0 ? row.options : existing.options,
          timesSeen: existing.times + (row.counted ? 1 : 0), lastSeenAt: now,
        })
        .where(and(eq(questionBank.id, existing.id), eq(questionBank.userId, userId)));
    } else {
      await db
        .insert(questionBank)
        .values({
          userId, label: row.label, labelKey: row.labelKey, kind: row.kind, options: row.options, ats: site.ats, host: site.host,
          outcome: row.outcome, catalogId, intent, notSame, lastSeenAt: now,
        })
        .onConflictDoNothing();
    }
  }
  // The cap: the longest unseen go first.
  const extra = await db.select({ id: questionBank.id }).from(questionBank).where(eq(questionBank.userId, userId)).orderBy(desc(questionBank.lastSeenAt)).offset(BANK_MAX_PER_USER);
  if (extra.length > 0) await db.delete(questionBank).where(and(eq(questionBank.userId, userId), inArray(questionBank.id, extra.map((e) => e.id))));
}

export type BankRow = typeof questionBank.$inferSelect;

export async function listBank(db: Db, userId: string): Promise<BankRow[]> {
  return db.select().from(questionBank).where(eq(questionBank.userId, userId)).orderBy(desc(questionBank.lastSeenAt)).limit(BANK_MAX_PER_USER);
}

export async function listUnlinkedLabels(db: Db, userId: string): Promise<Set<string>> {
  const rows = await db.selectDistinct({ key: questionBank.labelKey }).from(questionBank).where(and(eq(questionBank.userId, userId), eq(questionBank.notSame, true)));
  return new Set(rows.map((r) => r.key));
}

/** Wording -> the intent it was linked to ("NONE" for unlinked ones, so it is never classified again). */
export async function loadLinkedIntents(db: Db, userId: string): Promise<Map<string, string>> {
  const rows = await db.select({ key: questionBank.labelKey, intent: questionBank.intent, notSame: questionBank.notSame }).from(questionBank).where(eq(questionBank.userId, userId));
  const out = new Map<string, string>();
  for (const r of rows) {
    if (r.notSame) out.set(r.key, "NONE");
    else if (r.intent && out.get(r.key) !== "NONE") out.set(r.key, r.intent);
  }
  return out;
}

/** "This isn't the same question": the wording loses its link everywhere and is never linked again. */
export async function unlinkQuestion(db: Db, userId: string, id: string): Promise<boolean> {
  const [row] = await db.select({ key: questionBank.labelKey }).from(questionBank).where(and(eq(questionBank.id, id), eq(questionBank.userId, userId))).limit(1);
  if (!row) return false;
  await db.update(questionBank).set({ notSame: true, catalogId: null, intent: null }).where(and(eq(questionBank.userId, userId), eq(questionBank.labelKey, row.key)));
  return true;
}

/** Retention. Deliberately across all users. An unlinked wording is kept: forgetting it would link it again. */
export async function deleteOldQuestions(db: Db, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - BANK_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const gone = await db.delete(questionBank).where(and(lt(questionBank.lastSeenAt, cutoff), eq(questionBank.notSame, false))).returning({ id: questionBank.id });
  return gone.length;
}
