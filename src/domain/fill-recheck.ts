/**
 * Updates a run report from a read-only look at the form while the user works on it. Pure. Fields that still needed the
 * user and now hold a value become FILLED by "you"; one the user emptied again goes back to NEEDS_YOU.
 */
import { REPORT_LABEL_MAX, REPORT_MAX_ENTRIES, reportEntry, type FillReportEntry } from "./fill-report";
import { isEeoLabel } from "./form-field-mapping";

/** One field as it is on the page now. Holds personal data: never log it. */
export interface RecheckField {
  label: string;
  kind: string;
  required: boolean;
  filled: boolean;
  /** Voluntary self-ID: its value is never read or stored. */
  eeo: boolean;
  value?: string | readonly string[] | undefined;
  /** Option texts of a choice field, when known. */
  options?: readonly string[] | undefined;
}

/** The same shaping reportEntry applies to labels, so page fields and entries can be matched. */
export const reportLabelKey = (label: string): string => {
  const clean = label.replace(/\s+/g, " ").trim();
  return clean.length <= REPORT_LABEL_MAX ? clean : `${clean.slice(0, REPORT_LABEL_MAX - 1)}…`;
};

export const openToUser = (e: FillReportEntry) => e.outcome === "NEEDS_YOU" || e.outcome === "FAILED" || e.source === "you";

export function applyRecheck(entries: readonly FillReportEntry[], fields: readonly RecheckField[]): { entries: FillReportEntry[]; changed: boolean } {
  const byLabel = new Map<string, RecheckField[]>();
  for (const f of fields) byLabel.set(reportLabelKey(f.label), [...(byLabel.get(reportLabelKey(f.label)) ?? []), f]);
  const known = new Set(entries.map((e) => e.label));
  let changed = false;

  const next = entries.map((entry) => {
    const all = byLabel.get(entry.label);
    // Not on this page (another step, the confirmation page): leave it as it was.
    if (!all || !openToUser(entry)) return entry;
    const sameKind = all.filter((f) => f.kind === entry.kind);
    const matches = sameKind.length > 0 ? sameKind : all;
    // Several fields share the label: they cannot be told apart, so all of them must hold a value.
    const filled = matches.every((f) => f.filled);
    let updated: FillReportEntry;
    if (filled) {
      const eeo = entry.source === "eeo" || isEeoLabel(entry.label) || matches.some((f) => f.eeo);
      updated = reportEntry({
        label: entry.label, kind: entry.kind, required: entry.required, outcome: "FILLED", source: "you",
        value: eeo || matches.length > 1 ? undefined : matches[0]?.value,
        options: entry.options,
      });
    } else if (entry.source === "you") {
      updated = reportEntry({ label: entry.label, kind: entry.kind, required: entry.required, outcome: "NEEDS_YOU", source: "none", options: entry.options });
    } else {
      return entry;
    }
    if (updated.outcome === entry.outcome && updated.source === entry.source && updated.value === entry.value) return entry;
    changed = true;
    return updated;
  });

  // A required question that appeared since (a follow-up to an answer). Only when this is visibly the same form.
  if (fields.some((f) => known.has(reportLabelKey(f.label)))) {
    for (const f of fields) {
      const label = reportLabelKey(f.label);
      if (!f.required || f.filled || known.has(label) || label === "" || next.length >= REPORT_MAX_ENTRIES) continue;
      known.add(label);
      next.push(reportEntry({ label: f.label, kind: f.kind, required: true, outcome: "NEEDS_YOU", source: "none" }));
      changed = true;
    }
  }
  return { entries: next, changed };
}
