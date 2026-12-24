"use server";

import { z } from "zod";
import { db } from "@/db";
import { approveWorkdayChoice } from "@/lib/workday-approval";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { getRedis } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";

// Server Actions are public endpoints: the session is verified here and the run is owner-scoped.

const input = z.object({ applicationId: z.string().uuid(), choice: z.enum(["CREATE_ACCOUNT", "USE_SAVED_ACCOUNT"]) });

export async function chooseWorkdayAction(applicationId: string, choice: string): Promise<{ ok: boolean; error?: string }> {
  const { userId } = await verifySession();
  const parsed = input.safeParse({ applicationId, choice });
  if (!parsed.success) return { ok: false, error: "Invalid request." };
  return approveWorkdayChoice(db, getRedis(), { userId, ...parsed.data, keyring: usableVaultKeyring() });
}
