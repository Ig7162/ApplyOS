/** Reads one of the user's own resume files from private storage and extracts it. Nothing is stored or logged. */
import type { Db } from "@/db/application-transitions";
import { listResumeSources, type ResumeSource } from "@/db/ats-mirror";
import type { ExtractedResume } from "@/domain/ats-mirror";
import { extractDocx, extractPdf } from "./ats-extract";
import { MAX_RESUME_BYTES, resumeKeyOwner, sniffResume, type ObjectStorage } from "./storage";

export type LoadedResume =
  | { ok: true; source: ResumeSource; resume: ExtractedResume }
  | { ok: false; reason: "not_found" | "missing_file" | "unreadable" };

export async function loadResume(db: Db, storage: ObjectStorage, userId: string, sourceId: string): Promise<LoadedResume> {
  // The id is looked up among this user's own sources, so another user's resume is simply not there.
  const source = (await listResumeSources(db, userId)).find((s) => s.id === sourceId);
  if (!source || resumeKeyOwner(source.fileKey) !== userId) return { ok: false, reason: "not_found" };
  const bytes = await storage.get(source.fileKey);
  if (!bytes) return { ok: false, reason: "missing_file" };
  const kind = sniffResume(bytes);
  if (!kind || bytes.byteLength > MAX_RESUME_BYTES) return { ok: false, reason: "unreadable" };
  try {
    return { ok: true, source, resume: kind.ext === "pdf" ? await extractPdf(bytes) : extractDocx(bytes) };
  } catch {
    // Parser errors can quote the file, so they are dropped.
    return { ok: false, reason: "unreadable" };
  }
}
