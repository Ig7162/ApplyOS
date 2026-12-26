"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import { saveForNextTime, type ProfileSaveResult } from "@/db/profile-save";
import { INLINE_TEXT_MAX, INLINE_VALUES_MAX } from "@/domain/inline-fix";
import { reportKeyring } from "@/lib/report-keyring";
import { returnAnswered } from "@/lib/return-answered";
import { verifySession } from "@/lib/session";

const inputSchema = z.object({
  applicationId: z.string().uuid(),
  label: z.string().min(1).max(2000),
  values: z.array(z.string().max(INLINE_TEXT_MAX)).min(1).max(INLINE_VALUES_MAX),
  replace: z.boolean(),
});

/** The user ticked "Save this for next time?". The place it goes is decided here, from their own report. */
export async function saveToProfileAction(applicationId: string, label: string, values: string[], replace: boolean): Promise<ProfileSaveResult> {
  const { userId } = await verifySession();
  const input = inputSchema.safeParse({ applicationId, label, values, replace });
  if (!input.success) return { status: "unsaved", error: "Not saved. Check the answer." };
  if ((await getDemoSettings(db, userId)).on) return { status: "unsaved", error: "Demo mode is on: your profile is read only." };
  const result = await saveForNextTime(db, userId, reportKeyring(), input.data);
  if (result.status === "saved") {
    // Others stopped on the same fact may now carry on by themselves.
    await returnAnswered(userId);
    revalidatePath("/profile");
    revalidatePath("/setup");
    revalidatePath("/review");
  }
  return result;
}
