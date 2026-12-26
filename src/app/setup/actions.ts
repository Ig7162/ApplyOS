"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import { unlinkQuestion } from "@/db/question-bank";
import { saveBankAnswer, saveEmployerDetails, saveSetupAnswer, setPermission } from "@/db/setup-answers";
import { PERMISSION_KEYS } from "@/domain/permissions";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";
import { returnAnswered } from "@/lib/return-answered";

export interface SetupFormState {
  saved?: boolean;
  error?: string;
  /** What was typed, kept in the input when it was refused. */
  typed?: string;
}

// Every action re-verifies the session itself. Demo mode shows masked values, so nothing is edited while it is on.
const DEMO = "Turn demo mode off to change answers.";
const idSchema = z.string().min(1).max(60);
const valuesSchema = z.array(z.string().max(2000)).max(10);

export async function saveAnswerAction(_prev: SetupFormState, formData: FormData): Promise<SetupFormState> {
  const { userId } = await verifySession();
  if ((await getDemoSettings(db, userId)).on) return { error: DEMO };
  const id = idSchema.safeParse(formData.get("id"));
  const values = valuesSchema.safeParse(formData.getAll("value"));
  if (!id.success || !values.success) return { error: "That is too long." };
  const result = await saveSetupAnswer(db, userId, id.data, formData.has("clear") ? [] : values.data, reportKeyring());
  if (!result.ok) return { error: result.error, typed: values.data[0] ?? "" };
  await returnAnswered(userId);
  revalidatePath("/setup");
  return { saved: true };
}

export async function saveEmployerAction(_prev: SetupFormState, formData: FormData): Promise<SetupFormState> {
  const { userId } = await verifySession();
  if ((await getDemoSettings(db, userId)).on) return { error: DEMO };
  const parsed = z.record(z.string(), z.string().max(400)).safeParse(Object.fromEntries([...formData].filter(([k]) => !k.startsWith("$"))));
  const key = parsed.data?.key;
  if (!parsed.success || !key) return { error: "That is too long." };
  const result = await saveEmployerDetails(db, userId, key, parsed.data);
  if (!result.ok) return { error: result.error };
  await returnAnswered(userId);
  revalidatePath("/setup");
  return { saved: true };
}

export async function saveNewQuestionAction(_prev: SetupFormState, formData: FormData): Promise<SetupFormState> {
  const { userId } = await verifySession();
  if ((await getDemoSettings(db, userId)).on) return { error: DEMO };
  const id = z.string().uuid().safeParse(formData.get("id"));
  const value = z.string().trim().min(1).max(300).safeParse(formData.get("value"));
  if (!id.success || !value.success) return { error: "Type an answer first." };
  const result = await saveBankAnswer(db, userId, id.data, value.data);
  if (!result.ok) return { error: result.error, typed: value.data };
  await returnAnswered(userId);
  revalidatePath("/setup");
  return { saved: true };
}

export async function unlinkQuestionAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(formData.get("id"));
  if (id.success) await unlinkQuestion(db, userId, id.data);
  revalidatePath("/setup");
}

export async function setPermissionAction(_prev: SetupFormState, formData: FormData): Promise<SetupFormState> {
  const { userId } = await verifySession();
  if ((await getDemoSettings(db, userId)).on) return { error: DEMO };
  const key = z.enum(PERMISSION_KEYS).safeParse(formData.get("key"));
  const name = z.string().max(120).optional().safeParse(formData.get("name") ?? undefined);
  if (!key.success || !name.success) return { error: "That didn't work. Try again." };
  const result = await setPermission(db, userId, key.data, formData.get("on") === "on", name.data ? { name: name.data } : {});
  if (!result.ok) return { error: result.error };
  await returnAnswered(userId);
  revalidatePath("/setup/permissions");
  return { saved: true };
}
