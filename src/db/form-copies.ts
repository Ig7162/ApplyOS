import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  FORM_COPIES_OTHER, FORM_COPIES_PER_ATS, FORM_COPY_ATS, FORM_COPY_RETENTION_DAYS, formCopyFieldSchema, MAX_FORM_COPY_BYTES,
  type FormCopyAts, type FormCopyField,
} from "@/domain/form-copy";
import { formFailuresSchema, type FormFailure } from "@/domain/form-copy-lists";
import type { Db } from "./application-transitions";
import { formCopies } from "./schema";

export interface FormCopyRow {
  ats: FormCopyAts;
  host: string;
  hostFamily: string;
  signature: string;
  fields: FormCopyField[];
  html: string;
  /** What a live run could not fill on it; none = a look-only visit's copy. */
  failures?: FormFailure[] | undefined;
}

const rowSchema = z.object({
  ats: z.enum(FORM_COPY_ATS),
  host: z.string().max(300),
  hostFamily: z.string().max(300),
  signature: z.string().max(64),
  fields: z.array(formCopyFieldSchema).max(300),
  html: z.string().max(MAX_FORM_COPY_BYTES),
  failures: formFailuresSchema.default([]),
});

const noFailures = sql`${formCopies.failures} = '[]'::jsonb`;

/**
 * `html` must already be sanitized (domain/form-copy.ts). One per (site family, form); the oldest of an ATS go, counted
 * apart for forms that failed, so new looks never push those out. A later look at the same form keeps its failures.
 */
export async function saveFormCopy(db: Db, userId: string, row: FormCopyRow, now = new Date()): Promise<void> {
  const value = rowSchema.parse(row);
  await db
    .insert(formCopies)
    .values({ userId, ...value, capturedAt: now })
    .onConflictDoUpdate({ target: [formCopies.userId, formCopies.hostFamily, formCopies.signature], set: { ...value, ...(value.failures.length === 0 ? { failures: sql`${formCopies.failures}` } : {}), capturedAt: now } });
  const extra = await db
    .select({ id: formCopies.id })
    .from(formCopies)
    .where(and(eq(formCopies.userId, userId), eq(formCopies.ats, value.ats), value.failures.length === 0 ? noFailures : sql`not (${noFailures})`))
    .orderBy(desc(formCopies.capturedAt), desc(formCopies.id))
    .offset(value.ats === "other" ? FORM_COPIES_OTHER : FORM_COPIES_PER_ATS);
  if (extra.length > 0) await db.delete(formCopies).where(inArray(formCopies.id, extra.map((e) => e.id)));
}

export async function countFormCopies(db: Db, userId: string): Promise<number> {
  return db.$count(formCopies, eq(formCopies.userId, userId));
}

export async function listFormCopies(db: Db, userId: string): Promise<Array<FormCopyRow & { failures: FormFailure[]; capturedAt: Date }>> {
  const rows = await db.select().from(formCopies).where(eq(formCopies.userId, userId)).orderBy(desc(formCopies.capturedAt), desc(formCopies.id));
  return rows.flatMap((r) => {
    const parsed = rowSchema.safeParse(r);
    return parsed.success ? [{ ...parsed.data, capturedAt: r.capturedAt }] : [];
  });
}

export async function deleteOldFormCopies(db: Db, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - FORM_COPY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  return (await db.delete(formCopies).where(lt(formCopies.capturedAt, cutoff)).returning({ id: formCopies.id })).length;
}
