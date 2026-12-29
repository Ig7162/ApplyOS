"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import { deleteAccount } from "@/lib/account-delete";
import { getAuth } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { getRedis } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { getStorage } from "@/lib/storage-server";

export interface DeleteAccountState {
  error?: string;
}

const input = z.object({ email: z.string().trim().min(1).max(254), password: z.string().min(1).max(128) });

/** Everything of the signed-in user's, and only theirs. The email and the password are checked on every press. */
export async function deleteAccountAction(_prev: DeleteAccountState, formData: FormData): Promise<DeleteAccountState> {
  const { userId, email } = await verifySession();
  if ((await getDemoSettings(db, userId)).on) return { error: "Turn off demo mode first." };
  const parsed = input.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: "Enter your email and your ApplyOS password." };
  const requestHeaders = await headers();
  try {
    const result = await deleteAccount({
      db, redis: getRedis(), files: getStorage(), user: { userId, email }, typedEmail: parsed.data.email, password: parsed.data.password,
      verify: async (value) => (await getAuth().api.verifyPassword({ body: { password: value }, headers: requestHeaders })).status,
    });
    if (!result.ok) return { error: result.error };
  } catch (err) {
    logger.error({ errName: err instanceof Error ? err.name : "unknown" }, "account not deleted");
    return { error: "Something went wrong and your account is still here. Try again in a minute." };
  }
  try {
    // The session went with the account; this clears the cookie.
    await getAuth().api.signOut({ headers: requestHeaders });
  } catch {
    // A cookie for a session that no longer exists opens nothing.
  }
  redirect("/login?deleted=1");
}
