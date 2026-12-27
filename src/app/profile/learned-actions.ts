"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { deleteCorrection } from "@/db/corrections";
import { getDemoSettings } from "@/db/demo-mode";
import { deleteLearnedAnswer, updateLearnedAnswer } from "@/db/learned-answers";
import { verifySession } from "@/lib/session";

// Server Actions are public endpoints: each verifies the session and writes only the caller's rows.

const idSchema = z.uuid();
const valuesSchema = z.array(z.string().max(300)).max(20);

export async function updateLearnedAnswerAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = idSchema.safeParse(formData.get("id"));
  const values = valuesSchema.safeParse(formData.getAll("value"));
  if (id.success && values.success) await updateLearnedAnswer(db, userId, id.data, values.data);
  revalidatePath("/profile");
}

export async function deleteLearnedAnswerAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = idSchema.safeParse(formData.get("id"));
  if (id.success) await deleteLearnedAnswer(db, userId, id.data);
  revalidatePath("/profile");
}

export async function deleteCorrectionAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = idSchema.safeParse(formData.get("id"));
  if (id.success && !(await getDemoSettings(db, userId)).on) await deleteCorrection(db, userId, id.data);
  revalidatePath("/profile");
}
