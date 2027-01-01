"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { deleteSentRecord } from "@/db/sent-records";
import { getStorage } from "@/lib/storage-server";
import { verifySession } from "@/lib/session";

// Re-verifies the session and scopes by owner: Server Actions are public endpoints.
export async function deleteSentRecordAction(form: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(form.get("applicationId"));
  if (!id.success || (await loadDemo(db, userId)).on) return;
  await deleteSentRecord(db, getStorage(), userId, id.data);
  revalidatePath(`/applications/${id.data}/live`);
}
