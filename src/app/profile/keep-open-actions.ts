"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { setKeepOpenSeconds } from "@/db/prepared";
import { keepOpenSchema } from "@/domain/hold-policy";
import { verifySession } from "@/lib/session";

export interface KeepOpenState {
  ok?: boolean;
  error?: string;
}

export async function saveKeepOpenAction(_prev: KeepOpenState, formData: FormData): Promise<KeepOpenState> {
  const { userId } = await verifySession();
  const value = keepOpenSchema.safeParse(formData.get("keepOpenSeconds"));
  if (!value.success) return { error: "Pick one of the times." };
  await setKeepOpenSeconds(db, userId, value.data);
  revalidatePath("/profile");
  return { ok: true };
}
