"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { EeoKeyMissingError } from "@/db/eeo-storage";
import { saveDefaultProfile, setBaseResumeKey } from "@/db/profiles";
import { StaleProfileError } from "@/db/setup-answers";
import { parseProfileForm } from "@/domain/profile-form";
import { verifySession } from "@/lib/session";
import { getStorage } from "@/lib/storage-server";
import { getDemoSettings } from "@/db/demo-mode";
import { z } from "zod";
import { addBaseResume, removeBaseResume } from "@/db/base-resumes";
import { extractTech } from "@/domain/job-signals";
import { resumeText } from "@/lib/resume-text";
import { MAX_RESUME_BYTES, newResumeKey, resumeKeyOwner, sniffResume } from "@/lib/storage";

export interface ProfileFormState {
  ok?: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
}

// Every action re-verifies the session itself: Server Actions are public endpoints.

export async function saveProfileAction(_prev: ProfileFormState, formData: FormData): Promise<ProfileFormState> {
  const { userId } = await verifySession();
  const parsed = parseProfileForm(formData);
  if (!parsed.ok) return { fieldErrors: parsed.fieldErrors, error: "Please fix the highlighted fields." };
  try {
    await saveDefaultProfile(db, userId, parsed.value, new Date(), { setupVersion: Number(formData.get("setupVersion") ?? 0) });
  } catch (err) {
    if (err instanceof StaleProfileError) {
      return { error: "Answers changed on the setup page since you opened this form. Reload the page, then save again. Nothing was saved." };
    }
    if (err instanceof EeoKeyMissingError) {
      return { error: "Self-identification answers can't be saved: encryption isn't set up on this server. Nothing was saved." };
    }
    throw err;
  }
  revalidatePath("/profile");
  return { ok: true };
}

export async function uploadResumeAction(_prev: ProfileFormState, formData: FormData): Promise<ProfileFormState> {
  const { userId } = await verifySession();
  const file = formData.get("resume");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a PDF or DOCX file." };
  if (file.size > MAX_RESUME_BYTES) return { error: "File is too large (5 MB max)." };

  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffResume(bytes);
  if (!kind) return { error: "Only PDF or DOCX files are accepted." };

  const storage = getStorage();
  const key = newResumeKey(userId, kind.ext);
  await storage.put(key, bytes);

  const result = await setBaseResumeKey(db, userId, key);
  if (!result) {
    await storage.delete(key);
    return { error: "Save your profile before uploading a resume." };
  }
  // Delete the replaced file, but only if it is really this user's.
  if (result.previousKey && resumeKeyOwner(result.previousKey) === userId) await storage.delete(result.previousKey);
  revalidatePath("/profile");
  return { ok: true };
}

export async function deleteResumeAction(): Promise<void> {
  const { userId } = await verifySession();
  const result = await setBaseResumeKey(db, userId, null);
  if (result?.previousKey && resumeKeyOwner(result.previousKey) === userId) {
    await getStorage().delete(result.previousKey);
  }
  revalidatePath("/profile");
}

export async function addResumeAction(_prev: ProfileFormState, formData: FormData): Promise<ProfileFormState> {
  const { userId } = await verifySession();
  if ((await getDemoSettings(db, userId)).on) return { error: "Turn demo mode off to add a resume." };
  const file = formData.get("resume");
  const label = formData.get("label");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a PDF or DOCX file." };
  if (file.size > MAX_RESUME_BYTES) return { error: "File is too large (5 MB max)." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffResume(bytes);
  if (!kind) return { error: "Only PDF or DOCX files are accepted." };

  const storage = getStorage();
  const key = newResumeKey(userId, kind.ext);
  await storage.put(key, bytes);
  const result = await addBaseResume(db, userId, { label: typeof label === "string" ? label : "", key, tech: extractTech(await resumeText(bytes)) });
  if (!result.ok) {
    await storage.delete(key);
    return { error: result.error };
  }
  revalidatePath("/profile");
  return { ok: true };
}

export async function removeResumeAction(formData: FormData): Promise<void> {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse(formData.get("id"));
  if (!id.success || (await getDemoSettings(db, userId)).on) return;
  const key = await removeBaseResume(db, userId, id.data);
  if (key && resumeKeyOwner(key) === userId) await getStorage().delete(key);
  revalidatePath("/profile");
}
