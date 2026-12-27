"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { refreshCorrection } from "@/db/corrections";
import { savePreparedConsent, savePreparedFix } from "@/db/inline-fix";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { getRunReport } from "@/db/run-reports";
import { CONSENT_VALUE, consentTick } from "@/domain/ask-flow";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { answerFix, checkFixValues, INLINE_TEXT_MAX, INLINE_VALUES_MAX } from "@/domain/inline-fix";
import { MAPPING_LABEL_MAX } from "@/domain/label-cap";
import { learnedKindSchema } from "@/domain/learned-answers";
import { getRedis } from "@/lib/queue-server";
import { controlInputRecent } from "@/lib/redis";
import { reportKeyring } from "@/lib/report-keyring";
import { returnAnswered } from "@/lib/return-answered";
import { verifySession } from "@/lib/session";
import { sendRunSignal } from "@/queue/enqueue";

const inputSchema = z.object({
  applicationId: z.string().uuid(),
  label: z.string().min(1).max(200),
  values: z.array(z.string().max(INLINE_TEXT_MAX)).min(1).max(INLINE_VALUES_MAX),
});

export type InlineFixResult = { ok: true; saved: boolean; at: string } | { ok: false; error: string };

const BUSY = "You're typing in the browser — try again in a moment";
const GONE = "That field can't be answered here any more.";
const INVALID = "Check the answer and try again.";

/**
 * One answer for one "Needs you" field, or a change to one already answered. The field's kind and options come from the saved report, never the browser.
 * Waiting run: the worker is asked to fill it (FILL_FIELD). Prepared application: saved for "Open & finish".
 */
export async function submitInlineFixAction(applicationId: string, label: string, values: string[], resume?: boolean): Promise<InlineFixResult> {
  const { userId } = await verifySession();
  const input = inputSchema.safeParse({ applicationId, label, values });
  if (!input.success) return { ok: false, error: INVALID };
  const id = input.data.applicationId;
  const app = await getOwnedLiveSummary(db, userId, id);
  if (!app) return { ok: false, error: "Not found." };
  const at = new Date().toISOString();

  if (app.status === "FAILED" && app.failureCode === "PREPARED") {
    const saved = await savePreparedFix(db, userId, id, { label: input.data.label, values: input.data.values, at }, reportKeyring());
    if (!saved.ok) {
      return { ok: false, error: saved.reason === "no_key" ? "Answers can't be saved without the encryption key." : saved.reason === "invalid" ? INVALID : GONE };
    }
    await refreshCorrection(db, userId, { label: saved.label, kind: saved.kind, options: saved.options, values: saved.values }, reportKeyring());
    const kind = learnedKindSchema.safeParse(saved.kind);
    if (kind.success) {
      await saveLearnedAnswers(db, userId, id, [
        { label: saved.label, labelKey: normalizeLabel(saved.label), kind: kind.data, values: saved.values, ...(saved.options ? { optionsSeen: saved.options } : {}) },
      ]);
    }
    // That may have been the last open question: then it carries on by itself.
    await returnAnswered(userId);
    revalidatePath(`/applications/${id}/live`);
    revalidatePath("/review");
    return { ok: true, saved: true, at };
  }

  if (app.status !== "AWAITING_HUMAN") return { ok: false, error: GONE };
  const report = await getRunReport(db, userId, id, reportKeyring());
  if (!report?.readable) return { ok: false, error: GONE };
  const { needsYou, ai, filled, autoAck, skipped } = report.view;
  const entries = [...needsYou, ...ai, ...filled, ...autoAck, ...skipped];
  const entry = entries.find((e) => e.label === input.data.label);
  const fix = entry ? answerFix(entry, entries) : null;
  if (!entry || !fix) return { ok: false, error: GONE };
  const checked = checkFixValues(fix, input.data.values);
  if (!checked) return { ok: false, error: INVALID };
  const redis = getRedis();
  if (await controlInputRecent(redis, id)) return { ok: false, error: BUSY };
  await sendRunSignal(redis, id, { kind: "FILL_FIELD", label: entry.label, fieldKind: entry.kind, values: checked, attempt: app.attemptCount, actor: "USER", userId, at, ...(resume === true ? { resume: true } : {}) });
  return { ok: true, saved: false, at };
}

/**
 * "I agree - tick this box", for ONE lone consent box (domain/ask-flow.ts). `wording` is what the user was shown and
 * must be exactly the report's. A waiting run ticks it now; a prepared application keeps it for its very next run only
 * (db/consent-grants.ts). Never learned or reused.
 */
export async function tickConsentAction(applicationId: string, label: string, wording: string, resume?: boolean): Promise<InlineFixResult> {
  const { userId } = await verifySession();
  const input = z.object({ applicationId: z.string().uuid(), label: z.string().min(1).max(200), wording: z.string().min(1).max(MAPPING_LABEL_MAX) })
    .safeParse({ applicationId, label, wording });
  if (!input.success) return { ok: false, error: INVALID };
  const id = input.data.applicationId;
  const app = await getOwnedLiveSummary(db, userId, id);
  if (!app) return { ok: false, error: "Not found." };
  if (app.status === "FAILED" && app.failureCode === "PREPARED") {
    const at = new Date().toISOString();
    const saved = await savePreparedConsent(db, userId, id, { label: input.data.label, wording: input.data.wording, at }, reportKeyring());
    if (!saved.ok) return { ok: false, error: saved.reason === "no_key" ? "Answers can't be saved without the encryption key." : GONE };
    await returnAnswered(userId);
    revalidatePath(`/applications/${id}/live`);
    revalidatePath("/review");
    return { ok: true, saved: true, at };
  }
  if (app.status !== "AWAITING_HUMAN") return { ok: false, error: GONE };
  const report = await getRunReport(db, userId, id, reportKeyring());
  if (!report?.readable) return { ok: false, error: GONE };
  const { needsYou, ai, filled, autoAck, skipped } = report.view;
  const entries = [...needsYou, ...ai, ...filled, ...autoAck, ...skipped];
  const entry = entries.find((e) => e.label === input.data.label);
  const consent = entry ? consentTick(entry, entries) : null;
  if (!entry || !consent || consent.wording !== input.data.wording) return { ok: false, error: GONE };
  const redis = getRedis();
  if (await controlInputRecent(redis, id)) return { ok: false, error: BUSY };
  const at = new Date().toISOString();
  await sendRunSignal(redis, id, { kind: "FILL_FIELD", label: entry.label, fieldKind: "checkbox", values: [CONSENT_VALUE], attempt: app.attemptCount, actor: "USER", userId, at, ...(resume === true ? { resume: true } : {}) });
  return { ok: true, saved: false, at };
}

/** How the worker answered the request sent at `at`. */
export async function getInlineFixStateAction(applicationId: string, label: string, at: string): Promise<"PENDING" | "FILLED" | "FAILED" | "BUSY"> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(applicationId);
  if (!id.success) return "PENDING";
  const report = await getRunReport(db, userId, id.data, reportKeyring());
  if (!report?.readable) return "PENDING";
  const { needsYou, ai, filled, skipped } = report.view;
  const mark = [...needsYou, ...ai, ...filled, ...skipped].find((e) => e.label === label && e.fix?.at === at)?.fix;
  // SAVED: the run had closed by then, and the answer is kept for the next one.
  return mark ? (mark.state === "SAVED" ? "FILLED" : mark.state) : "PENDING";
}
