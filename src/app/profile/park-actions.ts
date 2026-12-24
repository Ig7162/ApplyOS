"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { setFreeSlotAfterMinutes } from "@/db/free-slot";
import { setParkAfterMinutes } from "@/db/prepared";
import { freeSlotAfterSchema } from "@/domain/free-slot";
import { parkAfterSchema } from "@/domain/prepared";
import { verifySession } from "@/lib/session";

export interface ParkFormState {
  ok?: boolean;
  error?: string;
}

export async function saveParkAfterAction(_prev: ParkFormState, formData: FormData): Promise<ParkFormState> {
  const { userId } = await verifySession();
  const park = parkAfterSchema.safeParse(formData.get("parkAfterMinutes"));
  if (!park.success) return { error: "Use 2 to 60 minutes." };
  const free = freeSlotAfterSchema.safeParse(formData.get("freeSlotAfterMinutes"));
  if (!free.success) return { error: "Free the slot: use 1 to 30 minutes, or 0 for off." };
  await setParkAfterMinutes(db, userId, park.data);
  await setFreeSlotAfterMinutes(db, userId, free.data);
  revalidatePath("/profile");
  return { ok: true };
}
