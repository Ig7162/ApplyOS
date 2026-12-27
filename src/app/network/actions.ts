"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { deleteAllContacts, deleteContact, importContacts, saveContact } from "@/db/contacts";
import { createReferralAsk, deleteReferralAsk, setReferralStatus } from "@/db/referral-asks";
import { CsvImportError, MAX_CSV_BYTES, parseConnectionsCsv } from "@/domain/connections-csv";
import { contactInputSchema, REFERRAL_STATUSES } from "@/domain/contacts";
import { consumeGenerationQuota } from "@/lib/generation-quota";
import { getRedis, getReferralDraftQueue } from "@/lib/queue-server";
import { verifySession } from "@/lib/session";
import { enqueueReferralDraft } from "@/queue/enqueue";

export interface NetworkActionState {
  ok?: boolean;
  message?: string;
  error?: string;
}

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints. Nothing here sends
// anything to anyone, and no contact data is logged.

const uuid = z.string().uuid();
const text = (fd: FormData, key: string): string => {
  const v = fd.get(key);
  return typeof v === "string" ? v : "";
};

export async function importContactsAction(_prev: NetworkActionState, fd: FormData): Promise<NetworkActionState> {
  const { userId } = await verifySession();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose your Connections.csv file." };
  if (file.size > MAX_CSV_BYTES) return { error: "The file is larger than 5 MB." };
  let parsed;
  try {
    parsed = parseConnectionsCsv(await file.text());
  } catch (e) {
    if (e instanceof CsvImportError) return { error: e.message };
    throw e;
  }
  const result = await importContacts(db, userId, parsed.contacts);
  revalidatePath("/network");
  return {
    ok: true,
    message: `Added ${result.added}, updated ${result.updated}, left ${result.unchanged} as they were, skipped ${parsed.skipped} unreadable rows.`,
  };
}

export async function saveContactAction(_prev: NetworkActionState, fd: FormData): Promise<NetworkActionState> {
  const { userId } = await verifySession();
  const id = text(fd, "id");
  if (id && !uuid.safeParse(id).success) return { error: "Invalid request." };
  const parsed = contactInputSchema.safeParse({
    firstName: text(fd, "firstName"),
    lastName: text(fd, "lastName"),
    company: text(fd, "company"),
    title: text(fd, "title"),
    profileUrl: text(fd, "profileUrl"),
    email: text(fd, "email"),
    relationship: text(fd, "relationship"),
    uncwAlum: fd.get("uncwAlum") === "on",
    notes: text(fd, "notes"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const result = await saveContact(db, userId, parsed.data, id || undefined);
  if (!result.ok) {
    const errors = {
      DUPLICATE_URL: "You already have a contact with that LinkedIn link.",
      NOT_FOUND: "That contact no longer exists.",
      LIMIT: "You have reached the contact limit.",
    };
    return { error: errors[result.reason] };
  }
  revalidatePath("/network");
  return { ok: true, message: id ? "Saved." : "Added." };
}

export async function deleteContactAction(fd: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = uuid.safeParse(fd.get("id"));
  if (!id.success) return;
  await deleteContact(db, userId, id.data);
  revalidatePath("/network");
}

export async function deleteAllContactsAction(): Promise<void> {
  const { userId } = await verifySession();
  await deleteAllContacts(db, userId);
  revalidatePath("/network");
}

const askSchema = z.object({ contactId: uuid, role: z.string().trim().min(1).max(200), channel: z.enum(["EMAIL", "LINKEDIN"]) });

/** Saves a template draft at once, then asks the worker for a model draft (a no-op when AI is off). */
export async function draftReferralAction(_prev: NetworkActionState, fd: FormData): Promise<NetworkActionState> {
  const { userId } = await verifySession();
  const parsed = askSchema.safeParse({ contactId: text(fd, "contactId"), role: text(fd, "role"), channel: text(fd, "channel") });
  if (!parsed.success) return { error: "Enter the role you want to ask about." };
  const result = await createReferralAsk(db, userId, parsed.data);
  if (!result) return { error: "That contact needs a company before you can draft an ask." };
  if (result.created) {
    // Best effort, and capped because each one may be a model call. The template is already saved either way.
    try {
      if ((await consumeGenerationQuota(getRedis(), `referral:${userId}`, 20)).allowed) {
        await enqueueReferralDraft(getReferralDraftQueue(), userId, result.ask.id);
      }
    } catch {
      /* Redis is down: keep the template. */
    }
  }
  revalidatePath("/network");
  return { ok: true, message: result.created ? "Drafted below. With AI set up, reload in a moment for a personalised version." : "You already have this draft below." };
}

export async function setReferralStatusAction(fd: FormData): Promise<void> {
  const { userId } = await verifySession();
  const parsed = z.object({ id: uuid, status: z.enum(REFERRAL_STATUSES) }).safeParse({ id: fd.get("id"), status: fd.get("status") });
  if (!parsed.success) return;
  await setReferralStatus(db, userId, parsed.data.id, parsed.data.status);
  revalidatePath("/network");
}

export async function deleteReferralAction(fd: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = uuid.safeParse(fd.get("id"));
  if (!id.success) return;
  await deleteReferralAsk(db, userId, id.data);
  revalidatePath("/network");
}
