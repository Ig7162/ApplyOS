/** Ties lint, PDF, storage and database together for the worker and the server actions. */
import type { Db } from "@/db/application-transitions";
import { getLatestTailored, getTailoringState, getTailorSubject, insertDraft, updateTailored, type TailorSubject } from "@/db/tailored-resumes";
import { hasErrors, lintTailoredResume, type LintReport } from "@/domain/resume-lint";
import { applyEdits, type TailoredResume } from "@/domain/resume-tailor";
import { renderResumePdf } from "./resume-pdf";
import { newResumeKey, resumeKeyOwner, type ObjectStorage } from "./storage";

async function renderAndStore(storage: ObjectStorage, userId: string, content: TailoredResume, subject: TailorSubject, posting: string) {
  const lint: LintReport = lintTailoredResume(content, subject.source, posting);
  const pdf = await renderResumePdf(content, subject.source.basics);
  if (pdf.pages > 1) lint.issues.push({ severity: "warning", code: "too_long", message: `The PDF runs to ${pdf.pages} pages` });
  const fileKey = newResumeKey(userId, "pdf");
  await storage.put(fileKey, pdf.bytes);
  return { lint, fileKey };
}

const removeOwn = async (storage: ObjectStorage, userId: string, keys: string[]) => {
  for (const key of keys) if (resumeKeyOwner(key) === userId) await storage.delete(key);
};

export async function saveNewDraft(
  db: Db,
  storage: ObjectStorage,
  input: { userId: string; applicationId: string; content: TailoredResume; subject: TailorSubject; posting: string },
): Promise<{ id: string; lint: LintReport; fileKey: string }> {
  const { userId, applicationId, content, subject, posting } = input;
  const { lint, fileKey } = await renderAndStore(storage, userId, content, subject, posting);
  const { id, staleKeys } = await insertDraft(db, { userId, applicationId, content, lint, fileKey });
  await removeOwn(storage, userId, staleKeys);
  return { id, lint, fileKey };
}

export type ReviewResult = { ok: true } | { ok: false; reason: "NOT_FOUND" | "ERRORS" };

/** Applies the user's edits, re-checks against their current data, and saves. Approval is refused while errors remain. */
export async function reviewTailored(
  db: Db,
  storage: ObjectStorage,
  input: { userId: string; applicationId: string; id: string; edits: Record<string, string>; approve: boolean },
): Promise<ReviewResult> {
  const { userId, applicationId, approve } = input;
  const row = await getLatestTailored(db, userId, applicationId);
  const subject = await getTailorSubject(db, userId, applicationId);
  if (!row || row.id !== input.id || !subject) return { ok: false, reason: "NOT_FOUND" };
  const content = applyEdits(row.content, input.edits);
  const posting = (await getTailoringState(db, userId, applicationId))?.postingText ?? "";
  const { lint, fileKey } = await renderAndStore(storage, userId, content, subject, posting);
  const blocked = approve && hasErrors(lint);
  const saved = await updateTailored(db, { userId, applicationId, id: row.id, content, lint, fileKey, status: approve && !blocked ? "APPROVED" : "DRAFT" });
  await removeOwn(storage, userId, [saved ? row.fileKey : fileKey]);
  if (!saved) return { ok: false, reason: "NOT_FOUND" };
  return blocked ? { ok: false, reason: "ERRORS" } : { ok: true };
}
