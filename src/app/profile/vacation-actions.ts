"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { setVacation } from "@/db/vacation";
import { verifySession } from "@/lib/session";

export interface VacationFormState {
  error?: string;
}

// Re-verifies the session and scopes by owner: Server Actions are public endpoints.
export async function saveVacationAction(_prev: VacationFormState, form: FormData): Promise<VacationFormState> {
  const { userId } = await verifySession();
  const until = form.get("until");
  const result = await setVacation(db, userId, { on: form.get("on") === "on", until: typeof until === "string" && until !== "" ? until : null });
  if (!result.ok) return { error: result.error };
  revalidatePath("/", "layout");
  return {};
}
