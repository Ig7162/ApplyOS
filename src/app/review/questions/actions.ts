"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { loadTopQuestions } from "@/db/handoff-killer";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { exactOptionIndex, learnableValues, MAX_LEARNED_OPTIONS_SEEN } from "@/domain/learned-answers";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";
import { returnAnswered } from "@/lib/return-answered";

const onlySchema = z.string().max(300).nullable();
const valuesSchema = z.array(z.string().max(300)).max(20);

/**
 * Saves answers to the top questions as learned answers. Which questions exist, their labels, kinds and options all come
 * from a fresh server computation for this user; the browser only names an input and gives its value, so a blocked
 * question is refused. `only` limits the save to one question ("Save" beside it).
 */
export async function saveTopAnswersAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const only = onlySchema.safeParse(formData.get("only"));
  if (!only.success) return;

  let saved = 0;
  for (const q of await loadTopQuestions(db, userId, reportKeyring())) {
    if (q.mode !== "answer" || (only.data !== null && q.key !== only.data)) continue;
    const input = valuesSchema.safeParse(formData.getAll(`a:${q.key}`));
    if (!input.success) continue;
    const values = learnableValues(input.data, q.kind);
    if (!values || (q.kind !== "checkboxes" && values.length !== 1)) continue;
    if (q.options.length > 0 && values.some((v) => exactOptionIndex(q.options, v) === null)) continue;
    const optionsSeen = q.options.length > 0 ? { optionsSeen: q.options.slice(0, MAX_LEARNED_OPTIONS_SEEN) } : {};
    saved += await saveLearnedAnswers(db, userId, q.sourceApplicationId, [{ label: q.label, labelKey: q.labelKey, kind: q.kind, values, ...optionsSeen }]);
  }
  await returnAnswered(userId);
  revalidatePath("/review");
  revalidatePath("/review/questions");
  redirect(`/review/questions?saved=${saved}`);
}
