"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { saveTimeAssumptions } from "@/db/analytics";
import { timeAssumptionsSchema } from "@/domain/analytics";
import { verifySession } from "@/lib/session";

export interface AssumptionsState {
  message?: string;
  error?: string;
}

/** A blank field is not zero. */
const number = z.string().trim().min(1).transform(Number);

export async function saveTimeAssumptionsAction(_prev: AssumptionsState, formData: FormData): Promise<AssumptionsState> {
  const { userId } = await verifySession();
  const form = z.object({ secondsPerField: number, overheadSeconds: number }).safeParse({
    secondsPerField: formData.get("secondsPerField"),
    overheadSeconds: formData.get("overheadSeconds"),
  });
  const parsed = form.success ? timeAssumptionsSchema.safeParse(form.data) : null;
  if (!parsed?.success) return { error: "Use whole numbers: 1 to 600 seconds per field, 0 to 3600 per application." };
  await saveTimeAssumptions(db, userId, parsed.data);
  revalidatePath("/insights");
  return { message: "Saved." };
}
