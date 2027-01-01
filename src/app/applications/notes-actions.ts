"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { saveNotes } from "@/db/notes";
import { verifySession } from "@/lib/session";

export interface NotesFormState {
  message?: string;
  error?: string;
}

// Re-verifies the session and scopes by owner: Server Actions are public endpoints.
export async function saveNotesAction(_prev: NotesFormState, form: FormData): Promise<NotesFormState> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(form.get("applicationId"));
  if (!id.success) return { error: "Invalid request." };
  // The page shows masked text then, which must never be saved over the real one.
  if ((await loadDemo(db, userId)).on) return { error: "Turn demo mode off to change notes." };
  const result = await saveNotes(db, userId, id.data, { note: form.get("note") ?? "", tags: form.get("tags") ?? "" });
  if (!result.ok) return { error: result.error };
  revalidatePath("/applications");
  revalidatePath(`/applications/${id.data}/live`);
  return { message: "Saved." };
}
