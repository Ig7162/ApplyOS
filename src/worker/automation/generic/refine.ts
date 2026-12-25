import { normalizeLabel } from "@/domain/form-field-mapping";
import type { GenericField, PageScan } from "./scan";

/**
 * Pure clean-up of a scan. Labels lose the current or empty value a custom control leaks into them, and fields of repeated
 * work / education panels get `entry` (and a label suffix), so an employer's address or phone is never read as the
 * candidate's own.
 */

const PROMPT_TAIL = /\s+(Select|Choose)( (a|an|one|your))?( [a-z]+){0,2}\s*(\.{3}|\u2026)?\s*(\*?)$/;

function cleanLabel(f: GenericField): string {
  if (f.kind !== "select" && f.kind !== "combobox" && f.kind !== "unknown") return f.label;
  let label = f.label;
  for (const value of f.current ?? []) {
    const star = /\s*\*$/.test(label) ? "*" : "";
    const bare = label.replace(/\s*\*$/, "");
    if (bare.length > value.length + 1 && bare.endsWith(` ${value}`)) label = `${bare.slice(0, -value.length).trim()}${star}`;
  }
  return label.replace(PROMPT_TAIL, "$5").trim() || f.label;
}

/** A panel holds the employer or school itself, or it is not an entry ("How many years of experience?"). */
const ANCHOR = /^(company|company name|employer|employer name|organization|school|school name|university|institution|job title|position|position title|title|degree)$/;

export function withEntries(fields: readonly GenericField[]): GenericField[] {
  const anchored = new Set(fields.flatMap((f) => (f.panel && ANCHOR.test(normalizeLabel(f.label)) ? [f.panel.section] : [])));
  const at = { experience: { index: 0, heading: -1, seen: new Set<string>() }, education: { index: 0, heading: -1, seen: new Set<string>() } };
  return fields.map((field) => {
    const { panel, ...f } = field;
    if (!panel || f.entry || !anchored.has(panel.section) || f.kind === "file" || /\?\s*\*?$/.test(f.label)) return f;
    const state = at[panel.section];
    const name = normalizeLabel(f.label);
    // A new heading over fields already seen, or a label that comes round again, is the next entry.
    if (state.index === 0 || state.seen.has(name) || (panel.number !== undefined && panel.heading !== state.heading)) {
      state.index += 1;
      state.seen.clear();
    }
    state.heading = panel.heading;
    state.seen.add(name);
    const suffix = ` (${panel.section === "experience" ? "Work Experience" : "Education"} ${state.index})`;
    return { ...f, label: `${f.label.slice(0, 400 - suffix.length)}${suffix}`, entry: { section: panel.section, index: state.index } };
  });
}

export function refineScan(scan: PageScan): PageScan {
  return { ...scan, fields: withEntries(scan.fields.map(({ current, ...f }) => ({ ...f, label: cleanLabel({ ...f, current }) }))) };
}
