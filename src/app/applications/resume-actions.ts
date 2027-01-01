"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { setResumeChoice } from "@/db/base-resumes";
import { loadDemo } from "@/db/demo-mode";
import { verifySession } from "@/lib/session";

// Re-verifies the session and scopes by owner: Server Actions are public endpoints.
export async function chooseResumeAction(form: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(form.get("applicationId"));
  const choice = z.union([z.literal(""), z.literal("main"), z.string().uuid()]).safeParse(form.get("choice"));
  if (!id.success || !choice.success || (await loadDemo(db, userId)).on) return;
  await setResumeChoice(db, userId, id.data, choice.data || null);
  revalidatePath(`/applications/${id.data}/live`);
}
