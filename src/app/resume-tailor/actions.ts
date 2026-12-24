"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { TransitionConflictError } from "@/db/application-transitions";
import { retryApplication, SubmitUnknownError } from "@/db/applications";
import { resumePrepared } from "@/db/prepared";
import { dailyCapMessage, withRunSlot } from "@/db/run-quota";
import { getAutoSubmitAttempt } from "@/db/submissions";
import { getLatestTailored, getProfileFacts, getTailoringState, rejectTailored, saveResumeFacts, saveTailorSettings, setTailoringState } from "@/db/tailored-resumes";
import { cleanPostingText } from "@/domain/job-posting";
import { resumeFactsSchema, workKey } from "@/domain/resume-facts";
import { logger } from "@/lib/logger";
import { getRedis, getResumeTailorQueue, getRunQueue } from "@/lib/queue-server";
import { consumeGenerationQuota } from "@/lib/generation-quota";
import { verifySession } from "@/lib/session";
import { getStorage } from "@/lib/storage-server";
import { reviewTailored } from "@/lib/tailored-resume-service";
import { enqueueApplicationRun, enqueueResumeTailor, sendRunSignal } from "@/queue/enqueue";
import { tailoredCardState } from "@/domain/tailored-card-state";

export interface TailorActionState {
  ok?: boolean;
  message?: string;
  error?: string;
}

// Every action re-verifies the session and scopes by owner: Server Actions are public endpoints.

const uuid = z.string().uuid();
const settingsSchema = z.object({ tailorResume: z.literal("on").optional(), autoUse: z.literal("on").optional() });
const text = (fd: FormData, key: string): string => {
  const v = fd.get(key);
  return typeof v === "string" ? v.trim() : "";
};
const csv = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);
const livePath = (id: string) => `/applications/${id}/live`;

export async function setTailoringAction(_prev: TailorActionState, fd: FormData): Promise<TailorActionState> {
  const { userId } = await verifySession();
  const parsed = settingsSchema.safeParse({ tailorResume: fd.get("tailorResume") ?? undefined, autoUse: fd.get("autoUse") ?? undefined });
  if (!parsed.success) return { error: "Invalid request." };
  await saveTailorSettings(db, userId, { tailorResume: parsed.data.tailorResume === "on", autoUse: parsed.data.autoUse === "on" });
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

/** Asks a run that is waiting for this user to put the approved resume on its form. Null when none is waiting. */
async function requestResumeSwap(userId: string, applicationId: string, tailoredResumeId: string): Promise<"SENT" | "FAILED" | null> {
  const app = await getOwnedLiveSummary(db, userId, applicationId);
  if (app?.status !== "AWAITING_HUMAN") return null;
  // Before the signal, so the worker's answer is never overwritten.
  await setTailoringState(db, userId, applicationId, { resumeUsed: "SWAPPING" });
  try {
    await sendRunSignal(getRedis(), applicationId, { kind: "SWAP_RESUME", tailoredResumeId, attempt: app.attemptCount, actor: "USER", userId, at: new Date().toISOString() });
    return "SENT";
  } catch {
    await setTailoringState(db, userId, applicationId, { resumeUsed: "SWAP_FAILED" });
    return "FAILED";
  }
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
    const onForm = (await getTailoringState(db, userId, appId))?.resumeUsed === "SWAPPED";
    return {
      ok: true,
      message: onForm ? "The tailored resume is already on this form. Attach your original there yourself if you want it." : "Your original resume will be used.",
    };
  }
  const edits: Record<string, string> = {};
  for (const [key, value] of fd.entries()) {
    if (key.startsWith("edit:") && typeof value === "string") edits[key.slice(5)] = value.slice(0, 600);
  }
  const result = await reviewTailored(db, getStorage(), { userId, applicationId: appId, id: tailoredId, edits, approve: intent.data === "approve" });
  const swap = result.ok && intent.data === "approve" ? await requestResumeSwap(userId, appId, tailoredId) : null;
  revalidatePath(livePath(appId));
  if (swap === "SENT") return { ok: true, message: "Approved. Uploading to the form…" };
  if (swap === "FAILED") return { ok: true, message: "Approved, but the running form could not be reached. Upload it yourself." };
  if (!result.ok) return { error: result.reason === "ERRORS" ? "Fix the red items before approving. Your edits are saved." : "This draft changed. Reload the page." };
  return { ok: true, message: intent.data === "approve" ? "Approved. The next run uploads this version." : "Saved." };
}

/**
 * "Reopen with tailored resume" (prepared) and "Retry with tailored resume" (failed): approves the draft if needed, then
 * takes the same path as "Open & finish" or Retry. The next run uploads the approved PDF.
 */
export async function runWithTailoredAction(applicationId: string, rowId: string, _prev: TailorActionState, fd: FormData): Promise<TailorActionState> {
  const { userId } = await verifySession();
  const ids = z.tuple([uuid, uuid]).safeParse([applicationId, rowId]);
  if (!ids.success) return { error: "Invalid request." };
  const [appId, tailoredId] = ids.data;
  const app = await getOwnedLiveSummary(db, userId, appId);
  const row = app ? await getLatestTailored(db, userId, appId) : null;
  if (!app || !row || row.id !== tailoredId) return { error: "This draft changed. Reload the page." };

  const card = tailoredCardState({
    status: app.status,
    failureCode: app.failureCode,
    resumeUsed: null,
    hasResume: true,
    submitAttempted: (await getAutoSubmitAttempt(db, appId)) !== null,
  });
  if (card.kind !== "reopen" && card.kind !== "retry") return { error: "This application can't be started again right now. Reload the page." };
  const checkedNotSubmitted = fd.get("checkedNotSubmitted") === "yes";
  if (card.kind === "retry" && card.mustConfirm && !checkedNotSubmitted) {
    return { error: "It may already have been submitted. Check your email, then tick the box." };
  }

  if (row.status !== "APPROVED") {
    if (fd.get("previewed") !== "yes") return { error: "Preview the PDF before approving" };
    const result = await reviewTailored(db, getStorage(), { userId, applicationId: appId, id: tailoredId, edits: {}, approve: true });
    revalidatePath(livePath(appId));
    if (!result.ok) return { error: result.reason === "ERRORS" ? "Fix the red items before approving." : "This draft changed. Reload the page." };
  }

  let queued: { id: string; attemptCount: number } | null = null;
  try {
    if (card.kind === "reopen") {
      queued = await resumePrepared(db, userId, appId);
    } else {
      const slot = await withRunSlot(db, userId, new Date(), () => retryApplication(db, userId, appId, { checkedNotSubmitted }), (a) => a !== null);
      if (!slot.allowed) return { error: dailyCapMessage(slot.cap) };
      queued = slot.value;
    }
  } catch (err) {
    if (!(err instanceof TransitionConflictError || err instanceof SubmitUnknownError)) throw err;
  }
  if (!queued) return { error: "This application changed. Reload the page." };
  // Best effort: if Redis is down the row stays QUEUED and the reaper re-enqueues it.
  try {
    await enqueueApplicationRun(getRunQueue(), db, queued.id, queued.attemptCount);
  } catch (err) {
    logger.warn({ err, applicationId: appId }, "enqueue failed; reaper will retry");
  }
  revalidatePath("/review");
  revalidatePath("/applications");
  redirect(livePath(appId));
}
