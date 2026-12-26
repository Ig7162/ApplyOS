"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { submitInlineFixAction } from "@/app/applications/[id]/live/inline-fix-actions";
import { db } from "@/db";
import { loadHandoffGroups } from "@/db/handoff-groups";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { checkFixValues, INLINE_TEXT_MAX, INLINE_VALUES_MAX } from "@/domain/inline-fix";
import { learnedKindSchema } from "@/domain/learned-answers";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

const inputSchema = z.object({
  key: z.string().min(1).max(500),
  values: z.array(z.string().max(INLINE_TEXT_MAX)).min(1).max(INLINE_VALUES_MAX),
  /** The applications the user was shown. Can only narrow who gets the answer. */
  shown: z.array(z.string().uuid()).min(1).max(200),
});

export interface GroupMemberResult {
  applicationId: string;
  company: string;
  /** This form's own wording, to ask how the fill went. */
  label: string;
  /** "sent": the running form was asked to fill it. "saved": kept for "Open & finish". */
  status: "sent" | "saved" | "failed";
  at?: string;
  error?: string;
}

export type GroupAnswerResult = { ok: true; results: GroupMemberResult[] } | { ok: false; error: string };

/**
 * One answer for every application stopped on the same question. The group, its labels, kinds and options are computed
 * here; each application then goes through the ordinary inline fix (same ownership, eligibility and typing guards).
 */
export async function answerHandoffGroupAction(key: string, values: string[], shown: string[]): Promise<GroupAnswerResult> {
  const { userId } = await verifySession();
  const input = inputSchema.safeParse({ key, values, shown });
  if (!input.success) return { ok: false, error: "Check the answer and try again." };
  const group = (await loadHandoffGroups(db, userId, reportKeyring())).find((g) => g.key === input.data.key);
  const members = group?.members.filter((m) => input.data.shown.includes(m.applicationId)) ?? [];
  if (!group || members.length === 0) return { ok: false, error: "That question isn't waiting any more." };
  const checked = checkFixValues(group, input.data.values);
  if (!checked) return { ok: false, error: "Check the answer and try again." };

  const results: GroupMemberResult[] = [];
  let learned = false;
  for (const m of members) {
    const base = { applicationId: m.applicationId, company: m.company, label: m.label };
    try {
      const sent = await submitInlineFixAction(m.applicationId, m.label, checked);
      if (!sent.ok) {
        results.push({ ...base, status: "failed", error: sent.error });
        continue;
      }
      results.push({ ...base, status: sent.saved ? "saved" : "sent", at: sent.at });
      // A prepared application has saved it already; a running one may not, if the fill fails.
      const kind = learnedKindSchema.safeParse(m.kind);
      const own = checkFixValues(m.fix, checked);
      if (learned || sent.saved || !kind.success || !own) continue;
      learned = true;
      await saveLearnedAnswers(db, userId, m.applicationId, [
        { label: m.label, labelKey: normalizeLabel(m.label), kind: kind.data, values: own, ...(m.options ? { optionsSeen: m.options } : {}) },
      ]).catch(() => undefined);
    } catch {
      // Never the error itself: it can quote the answer.
      if (!results.some((r) => r.applicationId === m.applicationId)) results.push({ ...base, status: "failed" });
    }
  }
  revalidatePath("/review");
  revalidatePath("/review/batch");
  return { ok: true, results };
}
