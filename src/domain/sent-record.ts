/** What is kept, for good, of what a company received. Pure. Personal data: never log it. */
import { z } from "zod";
import { DEMOGRAPHIC_RE, SECRET_RE, type FillReportEntry } from "./fill-report";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";
import { isPrivateScreeningLabel } from "./saved-screening";

export const sentAnswersSchema = z.object({
  answers: z.array(z.object({ label: z.string().max(2000), value: z.string().max(2000).optional() })).max(300),
  /** Required questions left to the user on the page: what they typed there is not known. */
  byHand: z.array(z.string().max(2000)).max(300),
});
export type SentAnswers = z.infer<typeof sentAnswersSchema>;

/** Self-identification, secrets and anything signed on a self-identification form: not even the question is kept. */
function neverKept(e: FillReportEntry): boolean {
  const label = e.wording ?? e.label;
  const plain = normalizeLabel(label);
  return e.source === "eeo" || e.signed === true || e.kind === "password" || isEeoLabel(label) || DEMOGRAPHIC_RE.test(plain) || SECRET_RE.test(plain);
}

export function sentAnswers(entries: readonly FillReportEntry[]): SentAnswers {
  const out: SentAnswers = { answers: [], byHand: [] };
  for (const e of entries) {
    if (neverKept(e)) continue;
    const label = e.wording ?? e.label;
    if (e.outcome === "NEEDS_YOU" || e.outcome === "FAILED") {
      if (e.required) out.byHand.push(label);
    } else if (e.outcome !== "SKIPPED") {
      // Private screening answers are listed without what was said, as in the run report.
      out.answers.push({ label, ...(e.value !== undefined && !isPrivateScreeningLabel(label) ? { value: e.value } : {}) });
    }
  }
  return out;
}

/** The resume file that went up, from the upload's own report entry. */
export function sentResumeKey(entries: readonly FillReportEntry[]): { key: string; tailored: boolean } | null {
  for (const e of entries) {
    const file = e.from?.file;
    if (file && (e.outcome === "FILLED" || e.outcome === "AI_FILLED")) return { key: file.key, tailored: file.tailored };
  }
  return null;
}
