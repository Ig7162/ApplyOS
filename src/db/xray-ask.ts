/**
 * The "Ask once" screen's reads and writes. The board is computed here from the user's own rows; a caller names a
 * question by key and gives values, nothing else.
 */
import type { Db } from "@/db/application-transitions";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { loadXrayViews, releaseSettled } from "@/db/xray";
import { orderBySimilarity, hostFamily } from "@/domain/batch-runs";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { checkFixValues } from "@/domain/inline-fix";
import { learnedKindSchema } from "@/domain/learned-answers";
import { buildAskBoard, type AskBoard } from "@/domain/xray-board";
import type { EeoKeyring } from "@/lib/eeo-crypto";

export async function loadAskBoard(db: Db, userId: string, keyring: EeoKeyring | null): Promise<AskBoard> {
  const views = await loadXrayViews(db, userId, keyring, { queuedWaiting: true });
  return buildAskBoard(views.map((v) => ({ applicationId: v.applicationId, company: v.company, role: v.role, requestedAt: v.row.requestedAt, questions: v.questions })));
}

export type SaveAskResult =
  | { ok: true; woken: Array<{ applicationId: string; attemptCount: number }> }
  | { ok: false; error: "gone" | "invalid" | "not_saved" };

/** Saves one answer for every application that asks it, and releases those with nothing left. */
export async function saveAskAnswer(db: Db, userId: string, keyring: EeoKeyring | null, key: string, values: readonly string[]): Promise<SaveAskResult> {
  const question = (await loadAskBoard(db, userId, keyring)).ask.find((q) => q.key === key);
  if (!question) return { ok: false, error: "gone" };
  const checked = checkFixValues(question, [...values]);
  if (!checked) return { ok: false, error: "invalid" };

  let saved = 0;
  const done = new Set<string>();
  for (const m of question.members) {
    const kind = learnedKindSchema.safeParse(m.kind);
    // One saved answer per wording and kind.
    const once = `${normalizeLabel(m.label)}|${m.kind}`;
    if (!kind.success || done.has(once)) continue;
    done.add(once);
    saved += await saveLearnedAnswers(db, userId, m.applicationId, [
      { label: m.label, labelKey: normalizeLabel(m.label), kind: kind.data, values: checked, ...(m.options.length > 0 ? { optionsSeen: m.options } : {}) },
    ]);
  }
  if (saved === 0) return { ok: false, error: "not_saved" };

  const woken = await releaseSettled(db, userId, keyring);
  if (woken.length < 2) return { ok: true, woken };
  // Similar ones next to each other, so they are queued back to back.
  const views = await loadXrayViews(db, userId, keyring, { applicationIds: woken.map((w) => w.applicationId) });
  const ordered = orderBySimilarity(
    woken.map((w) => {
      const view = views.find((v) => v.applicationId === w.applicationId);
      return { ...w, id: w.applicationId, family: view ? hostFamily(view.jobUrl) : "other", priority: 6, questions: new Set(view?.questions.map((q) => normalizeLabel(q.question.label))) };
    }),
  );
  return { ok: true, woken: ordered.map(({ applicationId, attemptCount }) => ({ applicationId, attemptCount })) };
}
