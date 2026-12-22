"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { getProfileFacts, rejectTailored, saveResumeFacts, setTailoringEnabled, setTailoringState } from "@/db/tailored-resumes";
import { cleanPostingText } from "@/domain/job-posting";
import { resumeFactsSchema, workKey } from "@/domain/resume-facts";
import { getRedis, getResumeTailorQueue } from "@/lib/queue-server";
import { consumeGenerationQuota } from "@/lib/generation-quota";
import { verifySession } from "@/lib/session";
import { getStorage } from "@/lib/storage-server";
import { reviewTailored } from "@/lib/tailored-resume-service";
import { enqueueResumeTailor } from "@/queue/enqueue";

export interface TailorActionState {
  ok?: boolean;
  message?: string;
  error?: string;
}

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

const uuid = z.string().uuid();
const text = (fd: FormData, key: string): string => {
  const v = fd.get(key);
  return typeof v === "string" ? v.trim() : "";
};
const csv = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);
const livePath = (id: string) => `/applications/${id}/live`;

export async function setTailoringAction(_prev: TailorActionState, fd: FormData): Promise<TailorActionState> {
  const { userId } = await verifySession();
  await setTailoringEnabled(db, userId, fd.get("tailorResume") === "on");
  revalidatePath("/profile");
  return { ok: true, message: "Saved." };
}

export async function saveFactsAction(_prev: TailorActionState, fd: FormData): Promise<TailorActionState> {
  const { userId } = await verifySession();
  const profile = await getProfileFacts(db, userId);
  if (!profile) return { error: "Save your profile first." };

  const work = profile.work.flatMap((w) => {
    const key = workKey(w);
    const i = fd.getAll("workKey").indexOf(key);
    if (i === -1) return profile.facts.work.filter((f) => f.key === key);
    const impacts = w.highlights.flatMap((bullet, j) => {
      const impact = text(fd, `work.${i}.impact.${j}`);
      return impact ? [{ bullet, impact }] : [];
    });
    return [{ key, technologies: csv(text(fd, `work.${i}.technologies`)), impacts }];
  });
  const projects = Array.from({ length: 10 }, (_, i) => i).flatMap((i) => {
    const name = text(fd, `project.${i}.name`);
    if (!name) return [];
    const bullets = text(fd, `project.${i}.bullets`)
      .split(/\r?\n/)
      .map((line, j) => ({ text: line.trim(), impact: text(fd, `project.${i}.impact.${j}`) }))
      .filter((b) => b.text);
    return [{ name, technologies: csv(text(fd, `project.${i}.technologies`)), bullets }];
  });

  const parsed = resumeFactsSchema.safeParse({ work, projects });
  if (!parsed.success) return { error: "Something is too long: impacts 300 characters, technologies 25 of 40 characters, project bullets 15." };
  if (!(await saveResumeFacts(db, userId, parsed.data))) return { error: "Save your profile first." };
  revalidatePath("/profile");
  return { ok: true, message: "Saved." };
}

export async function tailorResumeAction(applicationId: string, _prev: TailorActionState, fd: FormData): Promise<TailorActionState> {
  const { userId } = await verifySession();
  const id = uuid.safeParse(applicationId);
  if (!id.success) return { error: "Invalid request." };
  const pasted = cleanPostingText(text(fd, "posting").slice(0, 50_000));
  if (!(await setTailoringState(db, userId, id.data, pasted ? { postingText: pasted } : {}))) return { error: "Not found." };
  // Each draft is a model call: a per-hour cap on the button, on top of the worker's daily AI cap.
  if (!(await consumeGenerationQuota(getRedis(), `tailor:${userId}`, 10)).allowed) return { error: "Too many drafts this hour. Try again later." };
  await setTailoringState(db, userId, id.data, { generation: "QUEUED" });
  await enqueueResumeTailor(getResumeTailorQueue(), userId, id.data);
  revalidatePath(livePath(id.data));
  return { ok: true, message: "Writing your tailored resume. Reload in a minute." };
}

export async function reviewTailoredAction(applicationId: string, rowId: string, _prev: TailorActionState, fd: FormData): Promise<TailorActionState> {
  const { userId } = await verifySession();
  const ids = z.tuple([uuid, uuid]).safeParse([applicationId, rowId]);
  const intent = z.enum(["approve", "save", "original"]).safeParse(fd.get("intent"));
  if (!ids.success || !intent.success) return { error: "Invalid request." };
  const [appId, tailoredId] = ids.data;

  if (intent.data === "original") {
    await rejectTailored(db, userId, appId);
    revalidatePath(livePath(appId));
    return { ok: true, message: "Your original resume will be used." };
  }
  const edits: Record<string, string> = {};
  for (const [key, value] of fd.entries()) {
    if (key.startsWith("edit:") && typeof value === "string") edits[key.slice(5)] = value.slice(0, 600);
  }
  const result = await reviewTailored(db, getStorage(), { userId, applicationId: appId, id: tailoredId, edits, approve: intent.data === "approve" });
  revalidatePath(livePath(appId));
  if (!result.ok) return { error: result.reason === "ERRORS" ? "Fix the red items before approving. Your edits are saved." : "This draft changed. Reload the page." };
  return { ok: true, message: intent.data === "approve" ? "Approved. The next run uploads this version." : "Saved." };
}
