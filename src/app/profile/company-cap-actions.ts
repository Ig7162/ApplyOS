"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { setCompanyCap } from "@/db/company-cap";
import { verifySession } from "@/lib/session";

export interface CompanyCapFormState {
  ok?: boolean;
  error?: string;
}

/** A public endpoint: the session is verified here and only the caller's setting is written. */
export async function saveCompanyCapAction(_prev: CompanyCapFormState, formData: FormData): Promise<CompanyCapFormState> {
  const { userId } = await verifySession();
  try {
    await setCompanyCap(db, userId, formData.get("cap") ?? undefined);
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    return { error: "Use a number from 1 to 20." };
  }
  revalidatePath("/profile");
  return { ok: true };
}
