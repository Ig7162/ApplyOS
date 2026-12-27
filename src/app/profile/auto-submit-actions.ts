"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { saveAutoSubmitSettings } from "@/db/submissions";
import { verifySession } from "@/lib/session";

// Server Actions are public endpoints: the session is verified here and only the caller's row is written.

export interface AutoSubmitFormState {
  ok?: boolean;
  error?: string;
}

export async function saveAutoSubmitAction(_prev: AutoSubmitFormState, formData: FormData): Promise<AutoSubmitFormState> {
  const { userId } = await verifySession();
  const blocked = z.string().max(25_000).safeParse(formData.get("blockedCompanies") ?? "");
  if (!blocked.success) return { error: "The blocked list is too long." };
  try {
    await saveAutoSubmitSettings(db, userId, {
      enabled: formData.get("enabled") === "on",
      dailyCap: formData.get("dailyCap"),
      allowAiEssays: formData.get("allowAiEssays") === "on",
      blockedCompanies: blocked.data.split(/[\n,]/),
    });
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    return { error: "Use a daily limit from 1 to 50 and at most 100 blocked companies." };
  }
  revalidatePath("/profile");
  return { ok: true };
}
