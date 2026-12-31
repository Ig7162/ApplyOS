import type { CandidateAnswers } from "./candidate-answers";
import {
  isEeoLabel, isReferralSourceLabel, isSpokenLanguageLabel, mapAcknowledgment, mapField, mapGraduationConfirmation, mapRankedCheckboxes, matchLanguageOptions, matchOption, normalizeLabel, pronounCandidates,
  referralCandidates, type MappingResult,
} from "./form-field-mapping";
import { fitsOrigin, originCandidates } from "./referral-source";
import { isSkillsChecklist, skillsToTick } from "./skills-checklist";

/**
 * One answer for a group of tick boxes, the same in every filler (each used to know a different few). Pure; from the
 * saved answers only. A self-identification question is never answered here.
 */

export interface CheckboxGroup {
  label: string;
  required: boolean;
  options?: string[] | undefined;
  help?: string | undefined;
}

const WORK_KINDS_RE = /\b(type|kind)s? of work(ing)? (environment|arrangement|setting|model)s?\b|\bwork(ing)? (environment|arrangement|setting|model)s?\b.*\b(seeking|prefer\w*|looking for|open to|interested in)\b/;
const KIND_OPTION: ReadonlyArray<readonly ["REMOTE" | "HYBRID" | "ONSITE", RegExp]> = [
  ["HYBRID", /\bhybrid\b/],
  ["REMOTE", /\bremote\b|\bwork from home\b/],
  ["ONSITE", /\b(in person|on ?site|in (the )?office)\b/],
];

/** Remote, hybrid, in person: the ones the saved preference covers. */
function workKinds(options: readonly string[], saved: CandidateAnswers["remotePreference"]): string[] {
  if (!saved) return [];
  return options.filter((o) => {
    const kind = KIND_OPTION.find(([, re]) => re.test(normalizeLabel(o)))?.[0];
    return kind !== undefined && (saved === "ANY" || saved === kind);
  });
}

/** "How did you hear": the saved source, else where ApplyOS really found the job. Never a catch-all "Other". */
function heardFrom(options: string[], a: CandidateAnswers): { value: string; flag?: "check" } | null {
  const saved = a.referralSource;
  for (const candidate of saved ? referralCandidates(saved) : []) {
    if (candidate === "Other" && normalizeLabel(saved ?? "") !== "other") continue;
    const hit = matchOption(options, [candidate]);
    if (hit) return { value: hit };
  }
  const origin = a.jobOrigin;
  const hit = origin ? matchOption(options.filter((o) => fitsOrigin(o, origin)), originCandidates(origin)) : null;
  return hit ? { value: hit, ...(saved ? { flag: "check" as const } : {}) } : null;
}

export function mapCheckboxGroup(f: CheckboxGroup, a: CandidateAnswers): MappingResult {
  const options = f.options ?? [];
  const left: MappingResult = f.required ? { kind: "NEEDS_HUMAN", reason: "UNSUPPORTED_FIELD" } : { kind: "SKIP" };
  const tick = (values: string[]): MappingResult => (values.length > 0 ? { kind: "VALUE", value: values } : left);
  const group = { ...f, kind: "checkboxes" as const };
  const agreed = mapGraduationConfirmation(group, a.educationEnd) ?? mapAcknowledgment(group, a);
  if (agreed) return agreed;
  if (isEeoLabel(f.label) || a.unlinked?.has(normalizeLabel(f.label))) return left;
  const n = normalizeLabel(f.label);
  if (isSpokenLanguageLabel(f.label)) return tick(matchLanguageOptions(options, a.languages ?? []));
  const ranked = mapRankedCheckboxes(f, a);
  if (ranked) return ranked;
  if (/\bpronouns?\b/.test(n)) {
    const hit = a.pronouns ? matchOption(options, pronounCandidates(a.pronouns)) : null;
    return tick(hit ? [hit] : []);
  }
  if (isReferralSourceLabel(f.label)) {
    const heard = heardFrom(options, a);
    return heard ? { kind: "VALUE", value: [heard.value], ...(heard.flag ? { flag: heard.flag } : {}) } : left;
  }
  // What the resume names, marked to check: the user may know more of the list than it says.
  if (a.resumeText && isSkillsChecklist(f.label)) {
    const known = skillsToTick(options, a.resumeText);
    return known.length > 0 ? { kind: "VALUE", value: known, flag: "check" } : left;
  }
  if (WORK_KINDS_RE.test(n)) return tick(workKinds(options, a.remotePreference));
  // Boxes drawn where one answer is wanted (Yes / No, a degree, a range of years): the one the rules would choose.
  const one = mapField({ key: "", label: f.label, kind: "radio", required: f.required, options, ...(f.help ? { help: f.help } : {}) }, a);
  return one.kind === "VALUE" && !one.ack && typeof one.value === "string" && options.includes(one.value) ? { kind: "VALUE", value: [one.value], ...(one.flag ? { flag: one.flag } : {}) } : left;
}
