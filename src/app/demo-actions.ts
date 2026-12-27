"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { saveDemoSettings } from "@/db/demo-mode";
import { verifySession } from "@/lib/session";

const input = z.object({ on: z.boolean().optional(), hideSchool: z.boolean().optional(), hideEmployers: z.boolean().optional() }).strict();

/** Changes the signed-in user's own demo mode switch. The user is never taken from the browser. */
export async function setDemoModeAction(patch: unknown): Promise<{ ok: boolean }> {
  const { userId } = await verifySession();
  const parsed = input.safeParse(patch);
  if (!parsed.success) return { ok: false };
  await saveDemoSettings(db, userId, parsed.data);
  revalidatePath("/", "layout");
  return { ok: true };
}
