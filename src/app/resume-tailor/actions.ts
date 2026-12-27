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
import type { Apply } from "@/domain/draft-apply";
import { resumeFactsSchema, workKey } from "@/domain/resume-facts";
import type { ClaimRef } from "@/domain/resume-lint";
import { logger } from "@/lib/logger";
import { getRedis, getResumeTailorQueue, getRunQueue } from "@/lib/queue-server";
import { consumeGenerationQuota } from "@/lib/generation-quota";
import { verifySession } from "@/lib/session";
import { getStorage } from "@/lib/storage-server";
import { reviewTailored } from "@/lib/tailored-resume-service";
import { enqueueApplicationRun, enqueueResumeTailor, sendRunSignal } from "@/queue/enqueue";
import { readGeneration, stageValue, tailoredCardState, tailorFailureMessage } from "@/domain/tailored-card-state";
import { getTailorSubject } from "@/db/tailored-resumes";
import { bulletKeySchema, findBullet } from "@/domain/bullet-rewrite";
import { clearProposal, readProposal, saveProposal } from "@/lib/rewrite-proposals";
import { draftView, type DraftView } from "@/lib/tailor-view";
import { enqueueBulletRewrite } from "@/queue/enqueue";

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
  const state = await getTailoringState(db, userId, id.data);
  // Pressing twice must not spend a second model call or restart the clock.
  if (readGeneration(state?.generation ?? null, state?.updatedAt.getTime() ?? 0, Date.now()).kind === "working") {
    revalidatePath(livePath(id.data));
    return { ok: true };
  }
  // Each draft is a model call: a per-hour cap on the button, on top of the worker's daily AI cap.
  if (!(await consumeGenerationQuota(getRedis(), `tailor:${userId}`, 10)).allowed) return { error: "Too many drafts this hour. Try again later." };
  await setTailoringState(db, userId, id.data, { generation: stageValue("QUEUED", Date.now()) });
  try {
    await enqueueResumeTailor(getResumeTailorQueue(), userId, id.data);
  } catch (err) {
    logger.warn({ err, applicationId: id.data }, "tailor enqueue failed");
    await setTailoringState(db, userId, id.data, { generation: "QUEUE_DOWN" });
    revalidatePath(livePath(id.data));
    return { error: tailorFailureMessage("QUEUE_DOWN") };
  }
  revalidatePath(livePath(id.data));
  return { ok: true };
}

export interface DraftResult {
  draft?: DraftView;
  error?: string;
}

const version = z.number().int().nonnegative();
const editsSchema = z.record(bulletKeySchema, z.string().max(600));
const CHANGED = "This draft changed somewhere else. Reload the page.";
const claimRefsSchema = z
  .array(z.object({ at: z.union([bulletKeySchema, z.literal("skills")]), code: z.enum(["unsupported_number", "unsupported_tech"]), message: z.string().max(600) }))
  .min(1)
  .max(100);

const parseJson = (v: FormDataEntryValue): unknown => {
  try {
    return JSON.parse(String(v));
  } catch {
    return null;
  }
};

/** Saves a change to a draft and returns it re-checked. No page reload: the card keeps its place. */
async function saveDraft(userId: string, appId: string, rowId: string, change: { confirm?: ClaimRef[]; edits?: Record<string, string>; apply?: Apply; undo?: boolean; expectedVersion: number }): Promise<DraftResult> {
  const result = await reviewTailored(db, getStorage(), { userId, applicationId: appId, id: rowId, approve: false, edits: {}, ...change });
  if (!result.ok) return { error: result.reason === "REFUSED" ? `Not applied: ${result.detail}.` : CHANGED };
  const [row, subject] = await Promise.all([getLatestTailored(db, userId, appId), getTailorSubject(db, userId, appId)]);
  return row && subject ? { draft: draftView(row, subject.source, subject.company) } : { error: CHANGED };
}

/** Autosave of inline edits. An edited draft is a DRAFT again: unreviewed text is never uploaded. */
export async function saveTailoredEditsAction(applicationId: string, rowId: string, expectedVersion: number, edits: Record<string, string>): Promise<DraftResult> {
  const { userId } = await verifySession();
  const input = z.tuple([uuid, uuid, version, editsSchema]).safeParse([applicationId, rowId, expectedVersion, edits]);
  if (!input.success) return { error: "Invalid request." };
  return saveDraft(userId, input.data[0], input.data[1], { edits, expectedVersion });
}

/** "This is true — keep it": records flagged findings as the user's own claims. The draft is not approved by this. */
export async function confirmClaimsAction(applicationId: string, rowId: string, expectedVersion: number, claims: ClaimRef[], acknowledged: boolean): Promise<DraftResult> {
  const { userId } = await verifySession();
  const input = z.tuple([uuid, uuid, version, claimRefsSchema, z.literal(true)]).safeParse([applicationId, rowId, expectedVersion, claims, acknowledged]);
  if (!input.success) return { error: "Invalid request." };
  return saveDraft(userId, input.data[0], input.data[1], { confirm: input.data[3], expectedVersion });
}

/** The owner's latest draft of this application, or null when `rowId` is not it. */
async function ownedDraft(userId: string, applicationId: string, rowId: string) {
  const row = await getLatestTailored(db, userId, applicationId);
  return row && row.id === rowId ? row : null;
}

/** Asks the worker for one new version of one bullet. `keyword` must be one that bullet's own job or project shows. */
export async function rewriteBulletAction(applicationId: string, rowId: string, at: string, keyword?: string): Promise<{ error?: string }> {
  const { userId } = await verifySession();
  const input = z.tuple([uuid, uuid, bulletKeySchema, z.string().min(1).max(60).optional()]).safeParse([applicationId, rowId, at, keyword]);
  if (!input.success) return { error: "Invalid request." };
  const row = await ownedDraft(userId, applicationId, rowId);
  const subject = row ? await getTailorSubject(db, userId, applicationId) : null;
  if (!row || !subject || !findBullet(row.content, at)) return { error: CHANGED };
  if (keyword && !draftView(row, subject.source, subject.company).panel.usable.some((k) => k.keyword === keyword && k.bullets.includes(at))) {
    return { error: `Nothing about that bullet shows "${keyword}".` };
  }
  const redis = getRedis();
  if ((await readProposal(redis, rowId, at))?.status === "PENDING") return {};
  if (!(await consumeGenerationQuota(redis, `tailor-bullet:${userId}`, 40)).allowed) return { error: "Too many rewrites this hour. Try again later." };
  await saveProposal(redis, rowId, at, { status: "PENDING", at: Date.now() });
  try {
    await enqueueBulletRewrite(getResumeTailorQueue(), { userId, applicationId, rowId, at, ...(keyword ? { keyword } : {}) });
  } catch (err) {
    logger.warn({ err, applicationId }, "rewrite enqueue failed");
    await clearProposal(redis, rowId, at);
    return { error: tailorFailureMessage("QUEUE_DOWN") };
  }
  return {};
}

/** "Use it" or "Keep mine". The accepted text is read from the server's copy, never from the browser. */
export async function resolveRewriteAction(applicationId: string, rowId: string, at: string, accept: boolean, expectedVersion: number): Promise<DraftResult> {
  const { userId } = await verifySession();
  const input = z.tuple([uuid, uuid, bulletKeySchema, z.boolean(), version]).safeParse([applicationId, rowId, at, accept, expectedVersion]);
  if (!input.success) return { error: "Invalid request." };
  if (!(await ownedDraft(userId, applicationId, rowId))) return { error: CHANGED };
  const redis = getRedis();
  if (!accept) {
    await clearProposal(redis, rowId, at);
    return {};
  }
  const proposal = await readProposal(redis, rowId, at);
  if (proposal?.status !== "READY" || !proposal.text) return { error: "That suggestion is gone. Ask again." };
  const result = await saveDraft(userId, applicationId, rowId, { apply: { kind: "rewrite", at, text: proposal.text }, expectedVersion });
  if (result.draft) await clearProposal(redis, rowId, at);
  return result;
}

/** Puts a keyword your data supports, and the resume does not show, into the skills list. */
export async function addKeywordAction(applicationId: string, rowId: string, keyword: string, expectedVersion: number): Promise<DraftResult> {
  const { userId } = await verifySession();
  const input = z.tuple([uuid, uuid, z.string().min(1).max(60), version]).safeParse([applicationId, rowId, keyword, expectedVersion]);
  if (!input.success) return { error: "Invalid request." };
  const row = await ownedDraft(userId, applicationId, rowId);
  if (!row?.lint.keywords.unused.includes(keyword)) return { error: CHANGED };
  return saveDraft(userId, applicationId, rowId, { apply: { kind: "skill", keyword }, expectedVersion });
}

const bulletApplySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("append"), at: bulletKeySchema, text: z.string().trim().min(1).max(200) }),
  z.object({ kind: z.literal("original"), at: bulletKeySchema }),
]);
export type BulletApply = z.infer<typeof bulletApplySchema>;

/** "Apply it" for a suggestion on one bullet: the user's own words added to it, or their wording put back. */
export async function applyToBulletAction(applicationId: string, rowId: string, expectedVersion: number, apply: BulletApply): Promise<DraftResult> {
  const { userId } = await verifySession();
  const input = z.tuple([uuid, uuid, version, bulletApplySchema]).safeParse([applicationId, rowId, expectedVersion, apply]);
  if (!input.success) return { error: "Invalid request." };
  return saveDraft(userId, applicationId, rowId, { apply: input.data[3], expectedVersion });
}

export async function undoApplyAction(applicationId: string, rowId: string, expectedVersion: number): Promise<DraftResult> {
  const { userId } = await verifySession();
  const input = z.tuple([uuid, uuid, version]).safeParse([applicationId, rowId, expectedVersion]);
  if (!input.success) return { error: "Invalid request." };
  return saveDraft(userId, applicationId, rowId, { undo: true, expectedVersion });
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
  // The version on screen: approving something that changed since would approve a resume nobody has seen.
  const seen = Number(text(fd, "version") || Number.NaN);
  // "Approve anyway": only with the explicit acknowledgement. The service re-checks each finding itself.
  let confirm: ClaimRef[] | undefined;
  if (intent.data === "approve" && fd.has("confirm")) {
    const refs = claimRefsSchema.safeParse(fd.getAll("confirm").map(parseJson));
    if (!refs.success || fd.get("acknowledged") !== "yes") return { error: "Invalid request." };
    confirm = refs.data;
  }
  const result = await reviewTailored(db, getStorage(), {
    userId, applicationId: appId, id: tailoredId, edits, approve: intent.data === "approve",
    ...(confirm ? { confirm } : {}),
    ...(Number.isInteger(seen) ? { expectedVersion: seen } : {}),
  });
  const swap = result.ok && intent.data === "approve" ? await requestResumeSwap(userId, appId, tailoredId) : null;
  revalidatePath(livePath(appId));
  if (swap === "SENT") return { ok: true, message: "Approved. Uploading to the form…" };
  if (swap === "FAILED") return { ok: true, message: "Approved, but the running form could not be reached. Upload it yourself." };
  if (!result.ok) return { error: result.reason === "ERRORS" ? "Fix or confirm the items marked in red before approving." : "This draft changed. Reload the page." };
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

  const seen = text(fd, "version");
  if (seen && Number(seen) !== row.updatedAt.getTime()) return { error: "This draft changed. Reload the page." };

  if (row.status !== "APPROVED") {
    if (fd.get("previewed") !== "yes") return { error: "Preview the PDF before approving" };
    const result = await reviewTailored(db, getStorage(), { userId, applicationId: appId, id: tailoredId, edits: {}, approve: true });
    revalidatePath(livePath(appId));
    if (!result.ok) return { error: result.reason === "ERRORS" ? "Fix or confirm the red items before approving." : "This draft changed. Reload the page." };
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
