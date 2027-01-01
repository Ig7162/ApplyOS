/** The text of an uploaded resume, to read technology names from. Local only; never log it. */
import { resumeLines } from "@/domain/ats-mirror";
import { extractDocx, extractPdf } from "./ats-extract";
import { sniffResume } from "./storage";

/** "" when the file cannot be read. */
export async function resumeText(bytes: Uint8Array): Promise<string> {
  try {
    const kind = sniffResume(bytes);
    if (!kind) return "";
    const doc = kind.ext === "pdf" ? await extractPdf(bytes) : extractDocx(bytes);
    return resumeLines(doc).map((l) => l.text).join("\n");
  } catch {
    return "";
  }
}
