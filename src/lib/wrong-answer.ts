/**
 * "This is wrong": fixes this form through the existing Change path, stores the correction (or puts the saved answer
 * right), and finds the other forms that hold the same answer. Every function takes the `userId` of verifySession().
 * Values are personal data: only codes are logged.
 */
import { getOwnedLiveSummary } from "@/db/application-queries";
import type { Db } from "@/db/application-transitions";
import { dropCorrection, findSameAnswer, saveCorrection, type SameAnswer } from "@/db/corrections";
import { getDemoSettings } from "@/db/demo-mode";
import { deleteProof } from "@/db/form-proofs";
import { clearPreparedAnswer } from "@/db/inline-fix";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { peekSaved, saveForNextTime } from "@/db/profile-save";
import { getRunReport } from "@/db/run-reports";
import { routeOf } from "@/domain/answer-source";
import { ASK_NOTE, BLANK_NOTE, isCorrectable, type CorrectionEffect, type CorrectionReason } from "@/domain/corrections";
import type { FillReportEntry } from "@/domain/fill-report";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { answerFix, checkFixValues } from "@/domain/inline-fix";
import { learnedKindSchema } from "@/domain/learned-answers";
import type { EeoKeyring } from "@/lib/eeo-crypto";

export interface WrongDeps {
  db: Db;
  keyring: EeoKeyring | null;
  /** The existing Change path (live: FILL_FIELD; prepared: saved answers), with all its guards. */
  fix(applicationId: string, label: string, values: string[]): Promise<{ ok: true; saved: boolean; at: string } | { ok: false; error: string }>;
  log(codes: { reason: string; source: string }): void;
}

export type WrongAnswer = { do: "answer"; values: string[] } | { do: "blank" } | { do: "ask" };

export type WrongResult =
  | {
      ok: true;
      /** What happened to this form. */
      form: "filled" | "saved" | "cleared" | "browser" | "unchanged";
      /** What later forms will do: the correction's effect, or "source" when the saved answer itself was updated. */
      next: CorrectionEffect | "source";
      /** For the other-forms list; absent when the old answer cannot be told apart. */
      was?: string | undefined;
      kind: string;
      others: SameAnswer[];
    }
  | { ok: false; error: string };

const GONE = { ok: false, error: "That answer can't be corrected here any more." } as const;
const DEMO = { ok: false, error: "Turn demo mode off to correct answers." } as const;

async function load(d: WrongDeps, userId: string, applicationId: string, label: string) {
  const app = await getOwnedLiveSummary(d.db, userId, applicationId);
  const report = app ? await getRunReport(d.db, userId, applicationId, d.keyring) : null;
  if (!app || !report?.readable) return null;
  const { needsYou, ai, filled, autoAck, skipped } = report.view;
  const entries: FillReportEntry[] = [...needsYou, ...ai, ...filled, ...autoAck, ...skipped];
  const entry = entries.find((e) => e.label === label);
  if (!entry) return null;
  const prepared = app.status === "FAILED" && app.failureCode === "PREPARED";
  const open = prepared || app.status === "AWAITING_HUMAN";
  return { app, entries, entry, prepared, open };
}

export async function reportWrongAnswer(
  d: WrongDeps,
  userId: string,
  input: { applicationId: string; label: string; answer: WrongAnswer; reason: CorrectionReason; updateSaved: boolean },
): Promise<WrongResult> {
  if ((await getDemoSettings(d.db, userId)).on) return DEMO;
  const found = await load(d, userId, input.applicationId, input.label);
  if (!found || !isCorrectable(found.entry)) return GONE;
  const { entry, entries, prepared, open } = found;
  const id = input.applicationId;
  const was = entry.value;

  let values: string[] = [];
  if (input.answer.do === "answer") {
    const fix = answerFix(entry, entries, prepared);
    const checked = fix ? checkFixValues(fix, input.answer.values) : null;
    if (!checked) return { ok: false, error: "Check the answer and try again." };
    values = checked;
  }
  // Where the saved answer lives is read before the form (and so the report) changes.
  const source = input.updateSaved && values.length > 0 ? await peekSaved(d.db, userId, d.keyring, { applicationId: id, label: entry.label, values }) : null;
  let updated = false;
  if (source?.store === "profile") {
    updated = (await saveForNextTime(d.db, userId, d.keyring, { applicationId: id, label: entry.label, values, replace: true })).status === "saved";
  }

  let form: Extract<WrongResult, { ok: true }>["form"] = "unchanged";
  if (input.answer.do === "answer") {
    if (open) {
      const done = await d.fix(id, entry.label, values);
      if (!done.ok) return { ok: false, error: done.error };
      form = done.saved ? "saved" : "filled";
    }
  } else if (prepared) {
    const note = input.answer.do === "blank" ? BLANK_NOTE : ASK_NOTE;
    form = (await clearPreparedAnswer(d.db, userId, id, { label: entry.label, note }, d.keyring)) ? "cleared" : "unchanged";
  } else if (open) {
    // A live field cannot be emptied from here; the check of the form as it stood no longer counts.
    await deleteProof(d.db, userId, id);
    form = "browser";
  }

  if (source?.store === "learned") {
    const kind = learnedKindSchema.safeParse(entry.kind);
    updated = kind.success && (await saveLearnedAnswers(d.db, userId, id, [
      { label: entry.label, labelKey: normalizeLabel(entry.label), kind: kind.data, values, ...(entry.options ? { optionsSeen: entry.options } : {}) },
    ])) > 0;
  }

  const route = routeOf(entry);
  let next: Extract<WrongResult, { ok: true }>["next"] = "source";
  // The saved answer is right now: a correction would only hide later edits of it.
  if (updated) await dropCorrection(d.db, userId, entry.label, entry.kind);
  else {
    const effect = input.answer.do === "answer" ? "ANSWER" : input.answer.do === "blank" ? "BLANK" : "ASK";
    const stored = await saveCorrection(d.db, userId, {
      applicationId: id, label: entry.label, kind: entry.kind, options: entry.options, source: entry.source, effect, values, reason: input.reason, route,
    }, d.keyring);
    if (!stored) return GONE;
    next = stored;
  }
  d.log({ reason: input.reason, source: route });

  const others = was === undefined ? [] : await findSameAnswer(d.db, userId, { applicationId: id, label: entry.label, kind: entry.kind, was }, d.keyring);
  return { ok: true, form, next, kind: entry.kind, others, ...(others.length > 0 ? { was } : {}) };
}

export interface FixOthersResult {
  fixed: number;
  /** Company names of those that could not be changed. */
  failed: string[];
}

/** Recomputed here: only the user's own waiting and prepared forms that still hold `was`; never a submitted one. */
export async function fixOtherAnswers(
  d: WrongDeps,
  userId: string,
  input: { applicationId: string; label: string; kind: string; was: string; answer: WrongAnswer; ids: readonly string[] },
): Promise<FixOthersResult> {
  const out: FixOthersResult = { fixed: 0, failed: [] };
  if ((await getDemoSettings(d.db, userId)).on) return out;
  const same = await findSameAnswer(d.db, userId, input, d.keyring);
  for (const other of same.filter((s) => s.state !== "submitted" && input.ids.includes(s.applicationId))) {
    const found = await load(d, userId, other.applicationId, other.label);
    let ok = false;
    if (found?.open && input.answer.do === "answer") ok = (await d.fix(other.applicationId, other.label, input.answer.values)).ok;
    else if (found?.prepared && input.answer.do !== "answer") {
      const note = input.answer.do === "blank" ? BLANK_NOTE : ASK_NOTE;
      ok = await clearPreparedAnswer(d.db, userId, other.applicationId, { label: other.label, note }, d.keyring);
    }
    if (ok) out.fixed += 1;
    else out.failed.push(other.company);
  }
  return out;
}
