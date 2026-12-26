/**
 * "Smart handoff grouping": one question that several waiting or prepared applications are stopped on, answered once.
 * Pure. Works on labels, kinds and option texts of run reports, never on values.
 */
import { isFollowUpLabel } from "./follow-up";
import type { FillReportEntry } from "./fill-report";
import { isCurrentEmployeeQuestion, isWorkModelQuestion, normalizeLabel } from "./form-field-mapping";
import { inlineFix, type InlineFix } from "./inline-fix";
import { hasPersonalData, isOneTimeCodeLabel } from "./label-safety";
import { exactOptionIndex, FOLLOW_UP_RE, NOT_REUSABLE_RE, PER_JOB_RE } from "./learned-answers";

export const MIN_GROUP = 2;

export interface GroupCandidate {
  applicationId: string;
  company: string;
  role: string;
  mode: "waiting" | "prepared";
  /** When it started waiting for the user. */
  since: Date;
  /** The whole report of the current attempt. */
  entries: readonly FillReportEntry[];
}

export interface GroupMember {
  applicationId: string;
  company: string;
  role: string;
  mode: "waiting" | "prepared";
  /** This form's own wording, kind and input. */
  label: string;
  kind: string;
  options?: string[];
  fix: InlineFix;
}

export interface HandoffGroup {
  /** Stable id: normalized label and kind family. */
  key: string;
  label: string;
  /** Options every form offers, or none: a typed answer is then matched against each form when it is filled. */
  input: InlineFix["input"];
  options: string[];
  /** Longest waiting first. */
  members: GroupMember[];
}

const TEXT = new Set(["text", "textarea", "url"]);
const CHOICE = new Set(["select", "radio", "combobox"]);
const family = (kind: string): string => (TEXT.has(kind) ? "text" : CHOICE.has(kind) ? "choice" : kind);

/** The answer depends on the employer, the job or the question before it, so one answer must not go to several forms. */
function dependsOnForm(labelKey: string, kind: string): boolean {
  if (isWorkModelQuestion(labelKey) || isCurrentEmployeeQuestion(labelKey)) return true;
  return NOT_REUSABLE_RE.test(labelKey) || FOLLOW_UP_RE.test(labelKey) || isFollowUpLabel(labelKey) || (TEXT.has(kind) && PER_JOB_RE.test(labelKey));
}

/** The group's input, or null when the forms share no option. */
function groupInput(members: readonly GroupMember[]): InlineFix | null {
  const choices = members.every((m) => m.fix.input === "select" || m.fix.input === "checklist");
  if (choices) {
    const [first, ...rest] = members;
    const options = first!.fix.options.filter((o) => rest.every((m) => exactOptionIndex(m.fix.options, o) !== null));
    return options.length > 0 ? { input: first!.fix.input, options } : null;
  }
  const inputs = members.map((m) => m.fix.input);
  const typed = (["url", "email", "tel", "date"] as const).find((i) => inputs.includes(i));
  return { input: typed ?? (inputs.every((i) => i === "textarea") ? "textarea" : "text"), options: [] };
}

/** Largest group first, then the one that has waited longest. */
export function groupHandoffs(candidates: readonly GroupCandidate[]): HandoffGroup[] {
  const found = new Map<string, { since: number; members: GroupMember[] }>();
  const oldestFirst = [...candidates].sort((a, b) => a.since.getTime() - b.since.getTime() || a.applicationId.localeCompare(b.applicationId));
  for (const c of oldestFirst) {
    for (const entry of c.entries) {
      if (isOneTimeCodeLabel(entry.label) || hasPersonalData(entry.label)) continue;
      const fix = inlineFix(entry, c.entries);
      if (!fix) continue;
      const labelKey = normalizeLabel(entry.label);
      if (dependsOnForm(labelKey, entry.kind)) continue;
      const key = `${labelKey}|${family(entry.kind)}`;
      const group = found.get(key) ?? { since: c.since.getTime(), members: [] };
      found.set(key, group);
      if (group.members.some((m) => m.applicationId === c.applicationId)) continue;
      group.members.push({
        applicationId: c.applicationId, company: c.company, role: c.role, mode: c.mode,
        label: entry.label, kind: entry.kind, fix, ...(entry.options ? { options: entry.options } : {}),
      });
    }
  }
  return [...found]
    .filter(([, g]) => g.members.length >= MIN_GROUP)
    .sort(([, a], [, b]) => b.members.length - a.members.length || a.since - b.since)
    .flatMap(([key, g]) => {
      const input = groupInput(g.members);
      return input ? [{ key, label: g.members[0]!.label, ...input, members: g.members }] : [];
    });
}
