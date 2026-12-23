"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { setParkAfterMinutes } from "@/db/prepared";
import { verifySession } from "@/lib/session";

export interface ParkFormState {
  ok?: boolean;
  error?: string;
}

export async function saveParkAfterAction(_prev: ParkFormState, formData: FormData): Promise<ParkFormState> {
  const { userId } = await verifySession();
  try {
    await setParkAfterMinutes(db, userId, formData.get("parkAfterMinutes"));
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    return { error: "Use 2 to 60 minutes." };
  }
  revalidatePath("/profile");
  return { ok: true };
}
