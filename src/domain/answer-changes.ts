/**
 * What differs between the answers the user last looked at and what the form holds now. A form is often filled again after
 * it was read, so the review says "unchanged" or names each difference. Pure. Lines hold personal data: never log them.
 */
import { resumeLine } from "./answer-source";
import type { FillReportEntry } from "./fill-report";

export interface AnswerChange {
  label: string;
  /** Absent = it was blank then, or is blank now. */
  before?: string;
  after?: string;
}

export interface AnswerComparison {
  changes: AnswerChange[];
  /** Labels of answers whose value is never kept (self-ID, address), so a difference there cannot be seen. */
  hidden: string[];
}

const ANSWERED: ReadonlySet<string> = new Set(["FILLED", "AI_FILLED", "AI_DRAFT", "AUTO_ACK"]);

/** What is kept of a report as "looked at": the answers, and nothing else about them. */
export const asSeen = (entries: readonly FillReportEntry[]): FillReportEntry[] =>
  entries
    .filter((e) => ANSWERED.has(e.outcome))
    .map((e) => ({
      label: e.label, kind: e.kind, required: e.required, outcome: e.outcome, source: e.source,
      ...(e.value !== undefined ? { value: e.value } : {}),
      ...(e.from?.file ? { from: { file: e.from.file } } : {}),
    }));

/** By label; the same label twice is told apart by its place among them. */
function byLabel(entries: readonly FillReportEntry[]): Map<string, FillReportEntry> {
  const out = new Map<string, FillReportEntry>();
  const count = new Map<string, number>();
  for (const e of entries) {
    if (!ANSWERED.has(e.outcome)) continue;
    const n = (count.get(e.label) ?? 0) + 1;
    count.set(e.label, n);
    out.set(`${e.label}\n${n}`, e);
  }
  return out;
}

const text = (e: FillReportEntry): string | undefined => e.value?.replace(/\s+/g, " ").trim();
/** Shown only as "***": a value nobody can compare. */
const isHidden = (e: FillReportEntry): boolean => e.value === undefined || e.value === "***";
const shown = (e: FillReportEntry): string => (e.from?.file ? resumeLine(e.from.file) : isHidden(e) ? "filled, not shown here" : (e.value ?? ""));

export function compareAnswers(seen: readonly FillReportEntry[], now: readonly FillReportEntry[]): AnswerComparison {
  const then = byLabel(seen);
  const current = byLabel(now);
  const changes: AnswerChange[] = [];
  const hidden: string[] = [];
  for (const [key, e] of current) {
    const was = then.get(key);
    if (!was) {
      changes.push({ label: e.label, after: shown(e) });
      continue;
    }
    const [a, b] = [was.from?.file, e.from?.file];
    if (a && b) {
      if (a.key === b.key) continue;
      const same = resumeLine(a) === resumeLine(b);
      changes.push({ label: e.label, before: shown(was), after: same ? `${shown(e)}, a newer version` : shown(e) });
    } else if (isHidden(was) && isHidden(e)) hidden.push(e.label);
    else if (text(was) !== text(e)) changes.push({ label: e.label, before: shown(was), after: shown(e) });
  }
  for (const [key, e] of then) if (!current.has(key)) changes.push({ label: e.label, before: shown(e) });
  return { changes, hidden };
}
