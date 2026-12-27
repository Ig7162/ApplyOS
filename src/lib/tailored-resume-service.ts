/** Ties lint, PDF, storage and database together for the worker and the server actions. */
import type { Db } from "@/db/application-transitions";
import { getLatestTailored, getTailoringState, getTailorSubject, insertDraft, isUntouchedDraft, updateTailored, type TailoredRow, type TailorSubject } from "@/db/tailored-resumes";
import { autoUseBlockers, autoUseCode, differsFromSource, draftMatchesSource, isMachineContent, repairForAutoUse } from "@/domain/auto-use-gate";
import { confirmClaims, hasErrors, lintTailoredResume, type ClaimRef, type LintReport } from "@/domain/resume-lint";
import { realPosting } from "@/domain/job-posting";
import { applyChange, undoApply, refusal, withoutUndo, type Apply } from "@/domain/draft-apply";
import { applyEdits, type TailoredResume } from "@/domain/resume-tailor";
import { renderResumePdf } from "./resume-pdf";
import { newResumeKey, resumeKeyOwner, type ObjectStorage } from "./storage";

export interface RenderTiming {
  lintMs: number;
  /** Rendering and storing the file. */
  pdfMs: number;
}

async function renderAndStore(storage: ObjectStorage, userId: string, content: TailoredResume, subject: TailorSubject, posting: string) {
  const t0 = performance.now();
  const lint: LintReport = lintTailoredResume(content, subject.source, realPosting(posting, subject.company), subject.company);
  const t1 = performance.now();
  const pdf = await renderResumePdf(content, subject.source.basics);
  lint.pages = pdf.pages;
  if (pdf.pages > 1) lint.issues.push({ severity: "warning", code: "too_long", message: `The PDF runs to ${pdf.pages} pages` });
  const fileKey = newResumeKey(userId, "pdf");
  await storage.put(fileKey, pdf.bytes);
  const timing: RenderTiming = { lintMs: Math.round(t1 - t0), pdfMs: Math.round(performance.now() - t1) };
  return { lint, fileKey, timing };
}

export const removeOwn = async (storage: ObjectStorage, userId: string, keys: string[]) => {
  for (const key of keys) if (resumeKeyOwner(key) === userId) await storage.delete(key);
};

export async function saveNewDraft(
  db: Db,
  storage: ObjectStorage,
  input: { userId: string; applicationId: string; content: TailoredResume; subject: TailorSubject; posting: string },
): Promise<{ id: string; lint: LintReport; fileKey: string; timing: RenderTiming }> {
  const { userId, applicationId, content, subject, posting } = input;
  const { lint, fileKey, timing } = await renderAndStore(storage, userId, content, subject, posting);
  const { id, staleKeys } = await insertDraft(db, { userId, applicationId, content, lint, fileKey });
  await removeOwn(storage, userId, staleKeys);
  return { id, lint, fileKey, timing };
}

export interface AutoUseCandidate {
  id: string;
  content: TailoredResume;
  lint: LintReport;
  fileKey: string;
  /** The file the draft had before this check, to delete once the candidate replaces it. */
  staleKey: string;
}

/**
 * Re-checks a machine-written draft against the current profile for automatic use, repairing what it can. Returns what
 * to approve, or a reason code. The stored draft is not changed here.
 */
export async function prepareAutoUse(
  db: Db,
  storage: ObjectStorage,
  /** `waiting`: the draft was already there before this run. */
  input: { userId: string; applicationId: string; row: TailoredRow; subject: TailorSubject; posting: string; waiting: boolean },
): Promise<AutoUseCandidate | string> {
  const { userId, applicationId, row, subject, posting, waiting } = input;
  if (!isMachineContent(row.content) || !(await isUntouchedDraft(db, userId, applicationId, row.id))) return "DRAFT_WAITING";
  if (!draftMatchesSource(row.content, subject.source)) return "DRAFT_OUTDATED";
  let content: TailoredResume = { ...row.content, readFirst: waiting };
  let made = await renderAndStore(storage, userId, content, subject, posting);
  let blockers = autoUseBlockers(made.lint, content, subject.source);
  if (blockers.length > 0) {
    await removeOwn(storage, userId, [made.fileKey]);
    content = { ...repairForAutoUse(content, blockers, subject.source), readFirst: true };
    made = await renderAndStore(storage, userId, content, subject, posting);
    blockers = autoUseBlockers(made.lint, content, subject.source);
  }
  const code = blockers.length > 0 ? autoUseCode(blockers) : differsFromSource(content, subject.source) ? null : "NO_CHANGE";
  if (code) {
    await removeOwn(storage, userId, [made.fileKey]);
    return code;
  }
  return { id: row.id, content, lint: made.lint, fileKey: made.fileKey, staleKey: row.fileKey };
}

export type ReviewResult = { ok: true } | { ok: false; reason: "NOT_FOUND" | "ERRORS" | "CHANGED" } | { ok: false; reason: "REFUSED"; detail: string };

/** Applies the user's edits, re-checks against their current data, and saves. Approval is refused while errors remain. */
export async function reviewTailored(
  db: Db,
  storage: ObjectStorage,
  input: {
    userId: string;
    applicationId: string;
    id: string;
    edits: Record<string, string>;
    approve: boolean;
    /** The version (`updatedAt`) the user was looking at. A draft that moved on since is left alone. */
    expectedVersion?: number;
    /** A one-tap "Apply it". Refused when it would add an unsupported claim. A skill keyword must be one the data supports. */
    apply?: Apply;
    /** Takes back the last apply. */
    undo?: boolean;
    /** Flagged findings the user has explicitly confirmed as true. Needs `expectedVersion`. */
    confirm?: ClaimRef[];
  },
): Promise<ReviewResult> {
  const { userId, applicationId, approve } = input;
  const row = await getLatestTailored(db, userId, applicationId);
  const subject = await getTailorSubject(db, userId, applicationId);
  if (!row || row.id !== input.id || !subject) return { ok: false, reason: "NOT_FOUND" };
  if (input.expectedVersion !== undefined && row.updatedAt.getTime() !== input.expectedVersion) return { ok: false, reason: "CHANGED" };
  let content = applyEdits(row.content, input.edits);
  // Any other change after an apply ends the chance to undo it: undoing would take that change back too.
  if (Object.keys(input.edits).length > 0 || input.confirm) content = withoutUndo(content);
  const posting = (await getTailoringState(db, userId, applicationId))?.postingText ?? "";
  const lintOf = (c: TailoredResume) => lintTailoredResume(c, subject.source, realPosting(posting, subject.company), subject.company);
  if (input.undo) {
    const previous = undoApply(content);
    if (!previous) return { ok: false, reason: "NOT_FOUND" };
    content = previous;
  }
  if (input.apply) {
    const next = applyChange(content, input.apply);
    if (!next) return { ok: false, reason: "NOT_FOUND" };
    const detail = refusal(lintOf(content), lintOf(next));
    if (detail) return { ok: false, reason: "REFUSED", detail };
    content = next;
  }
  if (input.confirm?.length) {
    // Confirming is only ever about the version on screen.
    if (input.expectedVersion === undefined) return { ok: false, reason: "CHANGED" };
    const { issues } = lintOf(content);
    content = confirmClaims(content, issues, input.confirm, new Date().toISOString());
  }
  const { lint, fileKey } = await renderAndStore(storage, userId, content, subject, posting);
  const blocked = approve && hasErrors(lint);
  const saved = await updateTailored(db, { userId, applicationId, id: row.id, content, lint, fileKey, status: approve && !blocked ? "APPROVED" : "DRAFT" });
  await removeOwn(storage, userId, [saved ? row.fileKey : fileKey]);
  if (!saved) return { ok: false, reason: "NOT_FOUND" };
  return blocked ? { ok: false, reason: "ERRORS" } : { ok: true };
}
