import { isUnlabelledField } from "@/domain/label-safety";
import { MAPPING_LABEL_MAX } from "@/domain/label-cap";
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

/** Questions that belong to the panel they sit in, though worded as questions. */
const ENTRY_QUESTION = /\b(current (position|job|role|employer)|currently (work|employed|attend|study|enrolled)|work here|may we contact|reason for leaving|still (work|employed|attend|enrolled)|did you graduate)\b/;
/** Asked of the candidate, whatever heading stands above it: many forms leave out the question mark. */
const CANDIDATE_QUESTION = /^(are|do|will|would|can|have) you\b/;
const WORK_RIGHTS = /\b(authori[sz]ed|eligible|entitled) to work\b|\bsponsor(ship|ed)?\b/;

export function withEntries(fields: readonly GenericField[]): GenericField[] {
  // Entries the page numbers itself (ids, "Delete this ..." buttons): counted by those numbers, even a single one.
  const numbered = (section: "experience" | "education") => [...new Set(fields.flatMap((f) => (f.panel?.section === section && f.panel.at !== undefined ? [f.panel.at] : [])))].sort((a, b) => a - b);
  const ats = { experience: numbered("experience"), education: numbered("education") };
  const anchored = new Set(fields.flatMap((f) => (f.panel && ANCHOR.test(normalizeLabel(f.label)) ? [f.panel.section] : [])));
  const at = { experience: { index: 0, heading: -1, last: "", seen: new Set<string>() }, education: { index: 0, heading: -1, last: "", seen: new Set<string>() } };
  return fields.map((field) => {
    const { panel, ...f } = field;
    const name = normalizeLabel(f.label);
    const labelled = (section: "experience" | "education", index: number) => {
      const suffix = ` (${section === "experience" ? "Work Experience" : "Education"} ${index})`;
      return { ...f, label: `${f.label.slice(0, MAPPING_LABEL_MAX - suffix.length)}${suffix}`, entry: { section, index } };
    };
    if (panel && !f.entry && panel.at !== undefined) {
      if (f.kind === "file" || (CANDIDATE_QUESTION.test(name) && WORK_RIGHTS.test(name))) return f;
      const index = ats[panel.section].indexOf(panel.at) + 1;
      at[panel.section].index = index;
      at[panel.section].seen.add(name);
      return labelled(panel.section, index);
    }
    if (!panel || f.entry || !anchored.has(panel.section) || f.kind === "file" || ((/\?\s*\*?$/.test(f.label) || CANDIDATE_QUESTION.test(name)) && !ENTRY_QUESTION.test(name))) return f;
    const state = at[panel.section];
    // A new heading over fields already seen, or a label that comes round again, is the next entry. The same label twice
    // in a row is one question in two boxes (a month and a year).
    const repeated = state.seen.has(name) && state.last !== name;
    state.last = name;
    if (state.index === 0 || repeated || (panel.number !== undefined && panel.heading !== state.heading)) {
      state.index += 1;
      state.seen.clear();
    }
    state.heading = panel.heading;
    state.seen.add(name);
    return labelled(panel.section, state.index);
  });
}

const MONTH_RE = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$/i;

/** Which part of a date a list holds, from what it offers. */
function partOf(f: GenericField): "Day" | "Month" | "Year" | null {
  const options = (f.options ?? []).filter((o) => !/^[-\u2014 ]*$/.test(o));
  if (options.length === 0) return null;
  if (options.length >= 12 && options.filter((o) => MONTH_RE.test(o)).length >= 12) return "Month";
  if (options.every((o) => /^(19|20)\d\d$/.test(o))) return "Year";
  return options.length >= 28 && options.length <= 31 && options.every((o) => /^0?([1-9]|[12]\d|3[01])$/.test(o)) ? "Day" : null;
}

/** One question asked as day / month / year lists: each is named by its part. */
export function withDateParts(fields: readonly GenericField[]): GenericField[] {
  const parts = fields.map((f) => (f.kind === "select" ? partOf(f) : null));
  const shared = (i: number, j: number) => parts[i] != null && parts[j] != null && parts[i] !== parts[j] && fields[i]!.label === fields[j]!.label;
  return fields.map((f, i) => (shared(i, i - 1) || shared(i, i + 1) ? { ...f, label: `${f.label.slice(0, MAPPING_LABEL_MAX - 10)} (${parts[i]})` } : f));
}

const PAY_RE = /\b(salary|pay|compensation|wage|rate)\b/i;

/** Two boxes joined by "to": the second has no label of its own and belongs to the first one's question. */
export function withPairs(fields: readonly GenericField[]): GenericField[] {
  const named = fields.map((f) => ({ ...f }));
  named.forEach((f, i) => {
    const first = named[i - 1];
    if (!f.joined || !first || first.joined || !isUnlabelledField(f.label)) return;
    const stem = first.label.replace(/\(\s*required\s*\)|[*\u2731]/gi, " ").replace(/\s+/g, " ").trim().slice(0, MAPPING_LABEL_MAX - 12);
    // "From [ ] To [ ]": the words on the page already name them.
    if (/^from\b/i.test(stem)) return void (f.label = stem.replace(/^from/i, "To"));
    const [low, high] = PAY_RE.test(stem) ? ["minimum", "maximum"] : ["from", "to"];
    first.label = `${stem} (${low})`;
    f.label = `${stem} (${high})`;
  });
  return named;
}

const HAS_DISABILITY_RE = /\byes\b.*\bdisabilit/i;
const NO_DISABILITY_RE = /\bno\b.*\b(do not|don['’]?t)\b.*\b(disabilit|have one)/i;
export const DISABILITY_GROUP_LABEL = "Disability status (voluntary self-identification)";

/** A self-ID group with no question of its own is named by its options; the form's signature boxes are self-ID too. */
function withSelfId(fields: GenericField[]): GenericField[] {
  return fields.map((f) => {
    if (f.signs) return { ...f, eeoSection: true };
    const options = f.options ?? [];
    if (!options.some((o) => HAS_DISABILITY_RE.test(o)) || !options.some((o) => NO_DISABILITY_RE.test(o))) return f;
    return { ...f, eeoSection: true, ...(isUnlabelledField(f.label) ? { label: DISABILITY_GROUP_LABEL } : {}) };
  });
}

export function refineScan(scan: PageScan): PageScan {
  const fields = withSelfId(withEntries(withDateParts(withPairs(scan.fields.map(({ current, ...f }) => ({ ...f, label: cleanLabel({ ...f, current }) }))))));
  const count = (section: "experience" | "education") => Math.max(0, ...fields.map((f) => (f.entry?.section === section ? f.entry.index : 0)));
  const panels = { experience: count("experience"), education: count("education") };
  return { ...scan, fields, ...(!scan.entries && (panels.experience || panels.education) ? { panels } : {}) };
}
