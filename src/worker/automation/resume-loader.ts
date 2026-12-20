import { isValidResumeKey, sniffResume, type ObjectStorage } from "@/lib/storage";
import type { FileUpload } from "./types";

/**
 * Loads the stored base resume as an in-memory upload payload. The type comes from the file's magic bytes, and the
 * upload name is generic so the file name carries no personal data. Returns null when there is nothing usable.
 */
export async function loadResumeFile(storage: ObjectStorage, key: string | null): Promise<FileUpload | null> {
  if (!key || !isValidResumeKey(key)) return null;
  const bytes = await storage.get(key);
  if (!bytes) return null;
  const kind = sniffResume(bytes);
  if (!kind) return null;
  return { name: `resume.${kind.ext}`, mimeType: kind.contentType, buffer: Buffer.from(bytes) };
}
