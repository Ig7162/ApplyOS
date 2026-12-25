"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { loadForecasts } from "@/db/question-forecast";
import { learnableValues, type CapturedAnswer } from "@/domain/learned-answers";
import { MAX_FORECAST } from "@/domain/question-forecast";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";
import { returnAnswered } from "@/lib/return-answered";

const inputSchema = z.object({
  applicationId: z.string().uuid(),
  answers: z.array(z.object({ labelKey: z.string().min(1).max(300), value: z.string().max(300) })).max(MAX_FORECAST),
});

/**
 * Saves answers to forecast questions as learned answers. The label and kind are never taken from the browser: an
 * answer counts only for a question the server forecasts for this user's application, so blocked ones are refused.
 * Nothing goes to the AI.
 */
export async function saveUpcomingAnswersAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const keys = formData.getAll("labelKey");
  const values = formData.getAll("value");
  const input = inputSchema.safeParse({
    applicationId: formData.get("applicationId"),
    answers: keys.map((labelKey, i) => ({ labelKey, value: values[i] })),
  });
  if (!input.success) return;
  const { applicationId, answers } = input.data;
  const questions = (await loadForecasts(db, userId, [applicationId], reportKeyring())).get(applicationId) ?? [];

  const captured: CapturedAnswer[] = answers.flatMap(({ labelKey, value }) => {
    const q = questions.find((x) => x.labelKey === labelKey);
    if (!q?.answerable) return [];
    const clean = learnableValues([value], q.kind);
    return clean ? [{ label: q.label, labelKey, kind: q.kind, values: clean }] : [];
  });
  if (captured.length === 0) return;
  await saveLearnedAnswers(db, userId, applicationId, captured);
  await returnAnswered(userId);
  revalidatePath(`/applications/${applicationId}/live`);
  revalidatePath("/applications");
  revalidatePath("/review");
}
