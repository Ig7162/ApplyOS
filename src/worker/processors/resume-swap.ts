/** Handles one SWAP_RESUME signal while a run waits for the user. Never fails the run. */
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { getTailoredById, recordResumeSwapEvent, setTailoringState } from "@/db/tailored-resumes";
import { reportEntry, type FillReportEntry } from "@/domain/fill-report";
import type { FileUpload, ResumeSwap } from "../automation/types";
import type { createReportBuffer } from "./report-buffer";

export const SWAPPED_MESSAGE = "Tailored resume uploaded to the form";
const MANUAL_PREFIX = "Couldn't swap the resume automatically";
export const manualSwapMessage = (fileName: string) => `${MANUAL_PREFIX} — upload ${fileName} yourself`;
export const keptResumeMessage = (fileName: string) => `${MANUAL_PREFIX} — your normal resume is still on the form; upload ${fileName} to use the tailored one`;

export async function swapResume(d: {
  db: Db;
  userId: string;
  applicationId: string;
  tailoredResumeId: string;
  company: string;
  loadResume(key: string): Promise<FileUpload | null>;
  replace?: (file: FileUpload) => Promise<ResumeSwap>;
  report: ReturnType<typeof createReportBuffer>;
  signal: AbortSignal;
  log: Logger;
}): Promise<void> {
  const { db, userId, applicationId } = d;
  try {
    const row = await getTailoredById(db, userId, d.tailoredResumeId);
    if (!row || row.applicationId !== applicationId || row.status !== "APPROVED") {
      d.log.warn("resume swap refused: not an approved resume of this application");
      return;
    }
    const file = await d.loadResume(row.fileKey);
    const result: ResumeSwap = file && d.replace ? await d.replace(file) : { status: "UNAVAILABLE" };
    // The run ended while we worked: its record stands.
    if (d.signal.aborted) return;
    d.log.info({ status: result.status }, "resume.swap");
    if (result.status === "DEFERRED") {
      await setTailoringState(db, userId, applicationId, { resumeUsed: "SWAP_WAITING" });
      return;
    }

    const swapped = result.status === "REPLACED";
    const fileName = file?.name ?? "the tailored resume";
    // With the normal resume still attached this is only worth knowing: nothing is missing from the form.
    const kept = !swapped && !result.emptied && d.report.entries().some((e) => e.kind === "file" && e.outcome === "FILLED" && !/cover ?letter/i.test(e.label));
    const message = swapped ? SWAPPED_MESSAGE : kept ? keptResumeMessage(fileName) : manualSwapMessage(fileName);
    const isNote = (e: FillReportEntry) => e.kind === "file" && e.label.startsWith(MANUAL_PREFIX);
    if (swapped) {
      const label = result.label || "Resume";
      const entry = reportEntry({ label, kind: "file", required: true, outcome: "FILLED", source: "profile", value: fileName, from: { file: { tailored: true, key: row.fileKey, company: d.company } } });
      d.report.replace((e) => isNote(e) || (e.kind === "file" && e.label === entry.label), entry);
    } else {
      d.report.replace(isNote, reportEntry({ label: message, kind: "file", required: !kept, outcome: kept ? "SKIPPED" : "NEEDS_YOU", source: "none" }));
    }
    await d.report.flush();
    await recordResumeSwapEvent(db, userId, applicationId, message);
    // Last: the live page reads this to say how it went.
    await setTailoringState(db, userId, applicationId, { resumeUsed: swapped ? "SWAPPED" : "SWAP_FAILED" });
  } catch (e) {
    d.log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "resume swap failed");
    await setTailoringState(db, userId, applicationId, { resumeUsed: "SWAP_FAILED" }).catch(() => undefined);
  }
}
