"use server";

import { z } from "zod";
import { db } from "@/db";
import { getPostingText } from "@/db/ats-mirror";
import { checkKeywords, type KeywordCheck } from "@/domain/ats-keywords";
import { resumeLines } from "@/domain/ats-mirror";
import { loadResume } from "@/lib/ats-mirror-load";
import { verifySession } from "@/lib/session";
import { getStorage } from "@/lib/storage-server";

export interface KeywordState {
  error?: string;
  result?: KeywordCheck;
}

const input = z.object({
  source: z.string().max(64),
  applicationId: z.union([z.literal(""), z.string().uuid()]),
  posting: z.string().max(20_000, "That posting is too long. Paste the description only."),
});

/** Compares on request; the posting and the result are not saved. */
export async function checkKeywordsAction(_prev: KeywordState, formData: FormData): Promise<KeywordState> {
  const { userId } = await verifySession();
  const parsed = input.safeParse({
    source: formData.get("source") ?? "",
    applicationId: formData.get("applicationId") ?? "",
    posting: formData.get("posting") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message.includes("too long") ? parsed.error.issues[0].message : "Check the form and try again." };
  const { source, applicationId, posting } = parsed.data;

  // Pasted text wins over the chosen application.
  const text = posting.trim() || (applicationId ? await getPostingText(db, userId, applicationId) : null);
  if (!text) return { error: "Choose an application or paste a job posting." };

  const loaded = await loadResume(db, getStorage(), userId, source);
  if (!loaded.ok) return { error: "That resume could not be read." };
  const resumeText = resumeLines(loaded.resume).map((l) => l.text).join("\n");
  const result = checkKeywords(resumeText, text);
  if (result.found.length + result.implied.length + result.missing.length === 0) {
    return { error: "No technology keywords were recognised in that posting." };
  }
  return { result };
}
