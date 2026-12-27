/**
 * The run timeline: "what happened in this run". Pure. A step holds a kind, a sanitized label (a field or page name)
 * and counts. It NEVER holds a value: nothing here reads a report entry's `value`.
 */
import { z } from "zod";
import { DEMOGRAPHIC_RE, SECRET_RE, type FillReportEntry } from "./fill-report";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";

export const STEP_KINDS = [
  "OPENED",
  "PAGE",
  "FIELD_FILLED",
  "AI_ANSWERED",
  "RESUME_UPLOADED",
  "WAITING_FOR_YOU",
  "RESUMED",
  "SUBMITTED",
  "PARKED",
  "FAILED",
] as const;
export const stepKindSchema = z.enum(STEP_KINDS);
export type StepKind = z.infer<typeof stepKindSchema>;

/** The kinds that end a wait for the user. */
export const WAIT_END_KINDS: ReadonlySet<StepKind> = new Set(["RESUMED", "SUBMITTED", "PARKED", "FAILED"]);
/** The kinds that end an attempt. */
export const RUN_END_KINDS: ReadonlySet<StepKind> = new Set(["SUBMITTED", "PARKED", "FAILED"]);

const count = z.number().int().nonnegative();
/** Totals so far. `filled` = filled by rules, `ai` = written or picked by the model, `you` = typed by the user. */
export const stepCountsSchema = z.object({ filled: count, ai: count, needsYou: count, total: count, you: count.optional() });
export type StepCounts = z.infer<typeof stepCountsSchema>;

export const STEP_LABEL_MAX = 90;
export const MAX_STEPS_PER_ATTEMPT = 300;
export const MAX_SNAPSHOTS_PER_ATTEMPT = 4;

/** Published on `runStepsChannel(applicationId)` as JSON, once per step, as it happens. */
export const runStepEventSchema = z.object({
  v: z.literal(1),
  applicationId: z.string().uuid(),
  attempt: count,
  /** Increases by one within an attempt; use it to order and de-duplicate against getRunTimeline. */
  seq: z.number().int().positive(),
  at: z.iso.datetime(),
  kind: stepKindSchema,
  label: z.string().max(STEP_LABEL_MAX).optional(),
  counts: stepCountsSchema.optional(),
});
export type RunStepEvent = z.infer<typeof runStepEventSchema>;

export const runStepsChannel = (applicationId: string) => `applyos:run:${applicationId}:steps`;

export const EEO_STEP_LABEL = "Voluntary self-identification";

/** A label safe to store and show: no links, emails, long numbers or the listed personal strings. */
export function sanitizeStepLabel(label: string, redact: readonly string[] = []): string | undefined {
  const normalized = normalizeLabel(label);
  if (isEeoLabel(label) || DEMOGRAPHIC_RE.test(normalized)) return EEO_STEP_LABEL;
  if (SECRET_RE.test(normalized)) return "Password";
  let text = label
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[link]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/(?:\+|\()?\d[\d\s().-]{6,}\d/g, "[number]");
  for (const secret of redact) {
    const needle = secret.trim();
    if (needle.length >= 3) text = text.replace(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[you]");
  }
  text = text.replace(/\s+/g, " ").trim();
  if (text === "") return undefined;
  return text.length <= STEP_LABEL_MAX ? text : `${text.slice(0, STEP_LABEL_MAX - 1)}…`;
}

/** Counts of a run's report entries. */
export function tallyEntries(entries: readonly FillReportEntry[]): StepCounts {
  const counts = { filled: 0, ai: 0, needsYou: 0, total: entries.length, you: 0 };
  for (const e of entries) {
    if (e.outcome === "NEEDS_YOU" || e.outcome === "FAILED") counts.needsYou += 1;
    else if (e.outcome === "SKIPPED") continue;
    else if (e.source === "you") counts.you += 1;
    else if (e.outcome === "AI_FILLED" || e.outcome === "AI_DRAFT") counts.ai += 1;
    else counts.filled += 1;
  }
  return counts;
}

/** The step a freshly reported field becomes; null when nothing was put on the form. Reads label, kind and outcome only. */
export function stepForEntry(entry: Pick<FillReportEntry, "label" | "kind" | "outcome" | "source">): { kind: StepKind; label: string } | null {
  if (entry.outcome === "NEEDS_YOU" || entry.outcome === "FAILED" || entry.outcome === "SKIPPED") return null;
  // A file entry's label can be a whole message or a file name; only its type is kept.
  if (entry.kind === "file") {
    const resume = /resume|résumé|\bcv\b/i.test(entry.label);
    return resume ? { kind: "RESUME_UPLOADED", label: "Resume" } : { kind: "FIELD_FILLED", label: "File" };
  }
  const label = entry.source === "eeo" ? EEO_STEP_LABEL : entry.label;
  return { kind: entry.outcome === "AI_FILLED" || entry.outcome === "AI_DRAFT" ? "AI_ANSWERED" : "FIELD_FILLED", label };
}

/** Total time between each WAITING_FOR_YOU and the step that closed it; `actedOnly` skips waits the user ignored. */
export function waitingMs(steps: ReadonlyArray<{ kind: StepKind; at: Date; acted?: boolean | null }>, actedOnly = false): number {
  let since: Date | null = null;
  let total = 0;
  for (const s of steps) {
    if (s.kind === "WAITING_FOR_YOU") since = s.at;
    else if (since && WAIT_END_KINDS.has(s.kind)) {
      if (!actedOnly || s.acted) total += Math.max(0, s.at.getTime() - since.getTime());
      since = null;
    }
  }
  return total;
}
