"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { saveXraySettings } from "@/db/xray";
import { xrayWaitSchema } from "@/domain/xray";
import { verifySession } from "@/lib/session";

export interface XrayFormState {
  ok?: boolean;
  error?: string;
}

export async function saveXraySettingsAction(_prev: XrayFormState, formData: FormData): Promise<XrayFormState> {
  const { userId } = await verifySession();
  const wait = xrayWaitSchema.safeParse(formData.get("waitMinutes"));
  if (!wait.success) return { error: "Use 0 to 240 minutes." };
  await saveXraySettings(db, userId, { enabled: formData.get("enabled") === "on", waitMinutes: wait.data });
  revalidatePath("/profile");
  return { ok: true };
}
