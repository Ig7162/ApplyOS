"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import { deleteMailConnection, getMailConnection, saveMailConnection, setMailEnabled, type MailStatus } from "@/db/mail-connections";
import { logger } from "@/lib/logger";
import { getResumeTailorQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { enqueueMailTest } from "@/queue/mail-test";

// Server Actions are public endpoints: each verifies the session and touches only the caller's row. The app password
// goes in once and never comes back out; nothing here logs it or the address.

export interface MailFormState {
  ok?: boolean;
  error?: string;
}

const DEMO = "Turn demo mode off to change this.";

/** The caller, or null in demo mode, where the card is read only. */
async function editor(): Promise<string | null> {
  const { userId } = await verifySession();
  return (await getDemoSettings(db, userId)).on ? null : userId;
}

/** The worker signs in; the card reads the status back. */
async function queueTest(userId: string): Promise<boolean> {
  try {
    await enqueueMailTest(getResumeTailorQueue(), userId);
    return true;
  } catch {
    logger.warn("could not queue the inbox test");
    return false;
  }
}

export async function connectMailAction(_prev: MailFormState, formData: FormData): Promise<MailFormState> {
  const userId = await editor();
  if (!userId) return { error: DEMO };
  const keyring = usableVaultKeyring();
  if (!keyring) return { error: "This isn't set up on this server yet." };
  const input = z.object({ address: z.string(), appPassword: z.string() }).safeParse({ address: formData.get("address"), appPassword: formData.get("appPassword") });
  if (!input.success) return { error: "Enter your Gmail address and the app password." };
  try {
    await saveMailConnection(db, userId, input.data, keyring);
  } catch (e) {
    // A ZodError here would carry what was typed: only which box it was leaves this function.
    if (e instanceof z.ZodError) return { error: "Check the address. An app password is 16 letters." };
    logger.warn({ errName: e instanceof Error ? e.name : "unknown" }, "could not save the inbox connection");
    return { error: "Couldn't save it. Try again." };
  }
  await queueTest(userId);
  revalidatePath("/profile");
  return { ok: true };
}

export async function setMailEnabledAction(formData: FormData): Promise<void> {
  const userId = await editor();
  if (userId) await setMailEnabled(db, userId, formData.get("enabled") === "on");
  revalidatePath("/profile");
}

export async function testMailAction(): Promise<MailFormState> {
  const userId = await editor();
  if (!userId) return { error: DEMO };
  if (!(await getMailConnection(db, userId))) return { error: "Connect your Gmail first." };
  return (await queueTest(userId)) ? { ok: true } : { error: "Couldn't start the test. Try again." };
}

/** A status code and when it was set: nothing from the mail server. */
export async function getMailStatusAction(): Promise<{ status: MailStatus; checkedAt: number | null } | null> {
  const { userId } = await verifySession();
  const row = await getMailConnection(db, userId);
  return row ? { status: row.status, checkedAt: row.lastCheckedAt?.getTime() ?? null } : null;
}

export async function disconnectMailAction(): Promise<void> {
  const userId = await editor();
  if (userId) await deleteMailConnection(db, userId);
  revalidatePath("/profile");
}
