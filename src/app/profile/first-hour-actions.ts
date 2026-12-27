"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { saveFirstHourSettings } from "@/db/first-hour";
import { verifySession } from "@/lib/session";

export interface FirstHourFormState {
  ok?: boolean;
  error?: string;
}

/** A public endpoint: the session is verified here and only the caller's settings are written. */
export async function saveFirstHourAction(_prev: FirstHourFormState, formData: FormData): Promise<FirstHourFormState> {
  const { userId } = await verifySession();
  try {
    await saveFirstHourSettings(db, userId, {
      enabled: formData.get("enabled") === "on",
      minFit: formData.get("minFit") ?? undefined,
      maxPerDay: formData.get("maxPerDay") ?? undefined,
    });
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    return { error: "Use a fit score from 60 to 100 and 1 to 20 jobs a day." };
  }
  revalidatePath("/profile");
  return { ok: true };
}
