/** "Form read: 14 of 16 ready": what an application's row says about its X-ray. Pure; counts and fixed words only. */
import { coverageWords, type XrayCoverage, type XraySummary } from "./xray";

export interface FormLine {
  text: string;
  /** Held back for answers: offer "Answer" and "Run anyway". */
  waiting: boolean;
}

export function formLine(input: {
  state: "QUEUED" | "LOOKING" | "DONE" | "FAILED";
  code: string | null;
  coverage: XrayCoverage | null;
  releasedAt: Date | null;
  summary: XraySummary;
}): FormLine {
  const open = input.releasedAt === null;
  if (input.state === "QUEUED" || input.state === "LOOKING") {
    if (!open) return { text: "Form not read ahead", waiting: false };
    return { text: input.state === "LOOKING" ? "Reading the form…" : "Waiting to read the form", waiting: false };
  }
  const { total, ready, ask, yours } = input.summary;
  if (total === 0) {
    return { text: input.coverage === "complete" ? "Form read: nothing to answer" : coverageWords(input.coverage, input.code), waiting: false };
  }
  const parts = [`Form read: ${ready} of ${total} ready`];
  if (ask > 0) parts.push(`${ask} to answer`);
  if (yours > 0) parts.push(`${yours} you'll do`);
  if (input.coverage !== "complete") parts.push(coverageWords(input.coverage, input.code));
  return { text: parts.join(" · "), waiting: open && ask > 0 };
}
