/** "This is wrong" corrections (domain/corrections.ts). Every function is scoped by `userId`. Never log values. */
import { and, desc, eq, inArray, ne, or } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getRunReport } from "@/db/run-reports";
import { answerCorrections, applications } from "@/db/schema";
import {
  correctionEffectSchema,
  correctionKey,
  correctionLabel,
  correctionReasonSchema,
  correctionValues,
  findCorrection,
  optionsHash,
  type Correction,
  type CorrectionEffect,
  type CorrectionReason,
} from "@/domain/corrections";
import { compatible } from "@/domain/learned-answers";
import { decryptCorrection, encryptCorrection } from "@/lib/correction-crypto";
import type { EeoKeyring } from "@/lib/eeo-crypto";

export interface SavedCorrection extends Correction {
  label: string;
  reason: CorrectionReason;
  updatedAt: Date;
}

/**
 * Newest first. A stored answer that can no longer be read still keeps its question from the old route: it becomes
 * "ask me".
 */
export async function listCorrections(db: Db, userId: string, keyring: EeoKeyring | null): Promise<SavedCorrection[]> {
  const rows = await db.select().from(answerCorrections).where(eq(answerCorrections.userId, userId)).orderBy(desc(answerCorrections.updatedAt)).limit(500);
  return rows.map((r) => {
    let effect = correctionEffectSchema.catch("ASK").parse(r.effect);
    const values = effect === "ANSWER" ? decryptCorrection(r.answer, { userId, labelKey: r.labelKey, kind: r.kind }, keyring) : null;
    if (effect === "ANSWER" && !values) effect = "ASK";
    return {
      id: r.id, label: r.label, labelKey: r.labelKey, kind: r.kind, effect, values: values ?? [], optionsHash: r.optionsHash,
      reason: correctionReasonSchema.catch("MISREAD").parse(r.reason), updatedAt: r.updatedAt,
    };
  });
}

export interface SaveCorrection {
  applicationId: string;
  label: string;
  kind: string;
  options?: readonly string[] | undefined;
  /** The report entry's source, so a self-ID answer is never held. */
  source?: string | undefined;
  effect: CorrectionEffect;
  values: readonly string[];
  reason: CorrectionReason;
  /** A route code, never a value. */
  route: string;
}

/**
 * Upsert (the latest correction wins). ANSWER is kept only for what a learned answer may hold and with a key; anything
 * else is stored as "ask me". Returns what was stored, or null when the application is not this user's.
 */
export async function saveCorrection(db: Db, userId: string, c: SaveCorrection, keyring: EeoKeyring | null): Promise<CorrectionEffect | null> {
  const [app] = await db
    .select({ url: applications.jobUrl, ats: applications.atsProvider })
    .from(applications)
    .where(and(eq(applications.id, c.applicationId), eq(applications.userId, userId)));
  const labelKey = correctionKey(c.label);
  if (!app || labelKey === "") return null;
  const kind = c.kind.slice(0, 40);
  const question = { label: c.label, kind, options: c.options, source: c.source };
  const values = c.effect === "ANSWER" && keyring ? correctionValues(question, c.values) : null;
  const effect: CorrectionEffect = c.effect === "ANSWER" && !values ? "ASK" : c.effect;
  const row = {
    label: correctionLabel(c.label),
    effect,
    reason: correctionReasonSchema.parse(c.reason),
    route: c.route.slice(0, 60),
    optionsHash: c.reason === "WRONG_CHOICE" && effect === "ANSWER" && c.options && c.options.length > 0 ? optionsHash(c.options) : null,
    answer: values && keyring ? encryptCorrection(values, { userId, labelKey, kind }, keyring) : null,
    ats: app.ats ?? "unknown",
    host: URL.canParse(app.url) ? new URL(app.url).hostname : "",
  };
  await db
    .insert(answerCorrections)
    .values({ userId, labelKey, kind, ...row })
    .onConflictDoUpdate({ target: [answerCorrections.userId, answerCorrections.labelKey, answerCorrections.kind], set: { ...row, updatedAt: new Date() } });
  return effect;
}

/** Removes what is stored for this question (every compatible kind): its source was put right. */
export async function dropCorrection(db: Db, userId: string, label: string, kind: string): Promise<void> {
  const rows = await db
    .select({ id: answerCorrections.id, kind: answerCorrections.kind })
    .from(answerCorrections)
    .where(and(eq(answerCorrections.userId, userId), eq(answerCorrections.labelKey, correctionKey(label))));
  for (const r of rows) if (r.kind === kind || compatible(r.kind, kind)) await deleteCorrection(db, userId, r.id);
}

/** The user changed an answer they had corrected before: their latest word is the correction. */
export async function refreshCorrection(
  db: Db,
  userId: string,
  q: { label: string; kind: string; options?: readonly string[] | undefined; values: readonly string[] },
  keyring: EeoKeyring | null,
): Promise<void> {
  if (!keyring) return;
  const hit = findCorrection(q, await listCorrections(db, userId, keyring));
  if (!hit) return;
  // The user gave a value for a question they wanted blank: from now on it is asked.
  if (hit.effect === "BLANK") {
    await db.update(answerCorrections).set({ effect: "ASK", updatedAt: new Date() }).where(and(eq(answerCorrections.id, hit.id), eq(answerCorrections.userId, userId)));
    return;
  }
  if (hit.effect !== "ANSWER") return;
  const values = correctionValues(q, q.values);
  if (!values) return;
  await db
    .update(answerCorrections)
    .set({
      answer: encryptCorrection(values, { userId, labelKey: hit.labelKey, kind: hit.kind }, keyring),
      ...(hit.optionsHash !== null && q.options && q.options.length > 0 ? { optionsHash: optionsHash(q.options) } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(answerCorrections.id, hit.id), eq(answerCorrections.userId, userId)));
}

export async function deleteCorrection(db: Db, userId: string, id: string): Promise<boolean> {
  const gone = await db
    .delete(answerCorrections)
    .where(and(eq(answerCorrections.id, id), eq(answerCorrections.userId, userId)))
    .returning({ id: answerCorrections.id });
  return gone.length > 0;
}

export interface SameAnswer {
  applicationId: string;
  company: string;
  role: string;
  /** How that form words the question. */
  label: string;
  state: "waiting" | "prepared" | "submitted";
}

const OTHERS_MAX = 200;

/**
 * The user's other waiting, prepared and submitted applications whose current report holds the same answer to the same
 * question. A masked or missing answer matches nothing: it cannot be told apart.
 */
export async function findSameAnswer(
  db: Db,
  userId: string,
  q: { applicationId: string; label: string; kind: string; was: string },
  keyring: EeoKeyring | null,
): Promise<SameAnswer[]> {
  if (!keyring || q.was === "" || q.was.includes("***")) return [];
  const rows = await db
    .select({ id: applications.id, company: applications.company, role: applications.role, status: applications.status, failureCode: applications.failureCode })
    .from(applications)
    .where(and(
      eq(applications.userId, userId),
      ne(applications.id, q.applicationId),
      or(inArray(applications.status, ["AWAITING_HUMAN", "SUBMITTED"]), and(eq(applications.status, "FAILED"), eq(applications.failureCode, "PREPARED"))),
    ))
    .orderBy(desc(applications.updatedAt))
    .limit(OTHERS_MAX);
  const key = correctionKey(q.label);
  const out: SameAnswer[] = [];
  for (const row of rows) {
    const report = await getRunReport(db, userId, row.id, keyring);
    if (!report?.readable) continue;
    const { ai, filled } = report.view;
    const hit = [...ai, ...filled].find((e) => correctionKey(e.label) === key && compatible(e.kind, q.kind) && e.value === q.was);
    if (!hit) continue;
    const state = row.status === "SUBMITTED" ? "submitted" : row.status === "AWAITING_HUMAN" ? "waiting" : "prepared";
    out.push({ applicationId: row.id, company: row.company, role: row.role, label: hit.label, state });
  }
  return out;
}
