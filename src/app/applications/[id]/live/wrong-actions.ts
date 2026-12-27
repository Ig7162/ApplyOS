"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { peekSaved } from "@/db/profile-save";
import { correctionReasonSchema } from "@/domain/corrections";
import { INLINE_TEXT_MAX, INLINE_VALUES_MAX } from "@/domain/inline-fix";
import { logger } from "@/lib/logger";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";
import { fixOtherAnswers, reportWrongAnswer, type FixOthersResult, type WrongResult } from "@/lib/wrong-answer";
import { submitInlineFixAction } from "./inline-fix-actions";

// Server Actions are public endpoints: each verifies the session, and everything below is scoped by that user.

const label = z.string().min(1).max(200);
const values = z.array(z.string().max(INLINE_TEXT_MAX)).min(1).max(INLINE_VALUES_MAX);
const answer = z.discriminatedUnion("do", [
  z.object({ do: z.literal("answer"), values }),
  z.object({ do: z.literal("blank") }),
  z.object({ do: z.literal("ask") }),
]);
const inputSchema = z.object({ applicationId: z.uuid(), label, answer, reason: correctionReasonSchema, updateSaved: z.boolean() });

const INVALID = { ok: false, error: "Check the answer and try again." } as const;

const deps = () => ({
  db, keyring: reportKeyring(), fix: submitInlineFixAction,
  log: (codes: { reason: string; source: string }) => logger.info(codes, "answer.corrected"),
});

function refresh(applicationId: string): void {
  revalidatePath(`/applications/${applicationId}/live`);
  revalidatePath(`/applications/${applicationId}/ready`);
  revalidatePath("/review/batch");
  revalidatePath("/profile");
}

/** "This is wrong" on one answer. */
export async function reportWrongAnswerAction(input: z.input<typeof inputSchema>): Promise<WrongResult> {
  const { userId } = await verifySession();
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return INVALID;
  const result = await reportWrongAnswer(deps(), userId, parsed.data);
  if (result.ok) refresh(parsed.data.applicationId);
  return result;
}

/** The old value a ticked "update my saved answer" would replace, for the confirm. */
export async function peekSavedAnswerAction(applicationId: string, name: string, next: string[]): Promise<{ name: string; current: string } | null> {
  const { userId } = await verifySession();
  const parsed = z.object({ applicationId: z.uuid(), label, values }).safeParse({ applicationId, label: name, values: next });
  if (!parsed.success) return null;
  const found = await peekSaved(db, userId, reportKeyring(), parsed.data);
  return found ? { name: found.name, current: found.current } : null;
}

const othersSchema = z.object({ applicationId: z.uuid(), label, kind: z.string().max(40), was: z.string().max(INLINE_TEXT_MAX), answer, ids: z.array(z.uuid()).min(1).max(50) });

/** "Fix these too": the listed applications, checked again here. */
export async function fixOtherAnswersAction(input: z.input<typeof othersSchema>): Promise<FixOthersResult> {
  const { userId } = await verifySession();
  const parsed = othersSchema.safeParse(input);
  if (!parsed.success) return { fixed: 0, failed: [] };
  const result = await fixOtherAnswers(deps(), userId, parsed.data);
  refresh(parsed.data.applicationId);
  return result;
}
