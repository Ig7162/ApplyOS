"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { db } from "@/db";
import { deleteWorkdayAccount, setWorkdayAliasEmail } from "@/db/workday-accounts";
import { getAuth } from "@/lib/auth";
import { getRedis } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { revealWorkdayPassword, type RevealResult } from "@/lib/workday-reveal";

// Server Actions are public endpoints: each verifies the session and touches only the caller's rows.

const id = z.string().uuid();

/** The ApplyOS password is checked every time. Neither password is ever logged. */
export async function revealWorkdayPasswordAction(accountId: string, applyosPassword: string): Promise<RevealResult> {
  const { userId } = await verifySession();
  const parsedId = id.safeParse(accountId);
  const password = z.string().min(1).max(128).safeParse(applyosPassword);
  if (!parsedId.success || !password.success) return { ok: false, error: "Enter your ApplyOS password." };
  const requestHeaders = await headers();
  return revealWorkdayPassword({
    db, redis: getRedis(), userId, accountId: parsedId.data, applyosPassword: password.data, keyring: usableVaultKeyring(),
    verify: async (value) => (await getAuth().api.verifyPassword({ body: { password: value }, headers: requestHeaders })).status,
  });
}

export async function deleteWorkdayAccountAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const parsed = id.safeParse(formData.get("id"));
  if (parsed.success) await deleteWorkdayAccount(db, userId, parsed.data);
  revalidatePath("/profile");
}

export interface AliasFormState {
  ok?: boolean;
  error?: string;
}

export async function saveWorkdayAliasAction(_prev: AliasFormState, formData: FormData): Promise<AliasFormState> {
  const { userId } = await verifySession();
  try {
    await setWorkdayAliasEmail(db, userId, formData.get("email"));
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    return { error: "Enter an email address, or leave it empty." };
  }
  revalidatePath("/profile");
  return { ok: true };
}
