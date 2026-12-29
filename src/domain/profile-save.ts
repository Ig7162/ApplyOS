/**
 * "Save this for next time?": which place in the profile or on /setup a typed answer belongs in, if any. Pure. Nothing
 * is stored without the user's own tick (see lib/profile-save-service.ts). A setup answer is offered only when the
 * mapper, reading it back, gives this very question the very answer the user typed, so a reversed or bundled wording is
 * never saved the wrong way round. Values are personal data: never log them.
 */
import type { ApplicationPreferences, CommonAnswers, ResumeData } from "@/db/types";
import { ackCategories, isSignatureDateLabel, isSignatureLabel } from "./acknowledgments";
import { buildCandidateAnswers, type SetupInput, type CandidateAnswers } from "./candidate-answers";
import { companyKey } from "./company-match";
import { employerDetailField, employerKey, type EmployerField } from "./employer-details";
import { chooseSelectOption } from "./select-choice";
import { DEMOGRAPHIC_RE, SECRET_RE, type FillReportEntry } from "./fill-report";
import { isFollowUpLabel } from "./follow-up";
import { degreeHints, degreeName, isCodingLanguagePreference, isEeoLabel, mapField, matchYesNoOption, normalizeLabel, ruleNameFor, type FieldKind } from "./form-field-mapping";
import { homeAddressPart, isPostalCodeLabel } from "./home-address";
import { isOneTimeCodeLabel, isSignatureBlockLabel } from "./label-safety";
import { isAboutAnotherParty } from "./other-party";
import { catalogEntry, catalogIdFor, parseSetupAnswer, savedValue, type CatalogEntry, type SetupSources } from "./setup-catalog";

/** Blocked for the model, but the candidate's own fact with a place to keep it: the user may type it in the panel. */
export function isOwnProfileFact(label: string, kind: string): boolean {
  if (isAboutAnotherParty(label)) return false;
  return (
    homeAddressPart(label) !== null || isPostalCodeLabel(label) || employerDetailField(label) !== null && ENTRY_RE.test(label) ||
    ruleNameFor({ label, kind, required: true }) === "gpa" || isCodingLanguagePreference(label)
  );
}

const ENTRY_RE = /\(\s*work experience (\d+)\s*\)\s*\*?\s*$/i;

export type SaveTarget =
  | { store: "setup"; ids: string[] }
  | { store: "gpa"; education: number }
  | { store: "degree"; education: number }
  | { store: "eduDate"; education: number; which: "startDate" | "endDate" }
  | { store: "postalCode" }
  | { store: "employer"; key: string; field: Exclude<EmployerField, "addressLine2"> };

export interface SaveSources extends SetupSources {
  resume: ResumeData;
  common: CommonAnswers;
  preferences: ApplicationPreferences;
  grants?: SetupInput["grants"] | undefined;
}

/** Never offered: employer-specific, and clearance (private screening data). */
const NEVER_IDS: ReadonlySet<string> = new Set(["previouslyEmployedAtEmployer", "noOutsideApplications", "clearanceLevel", "governmentEmployee"]);
const PLAIN_INPUTS: ReadonlySet<string> = new Set(["yesno", "onlyYes", "choice", "text", "url", "date", "number"]);
const PAST_PAY_RE = /\b(history|previous|former|past|last|most recent|prior|current)\b.{0,30}\b(salary|pay|compensation)\b|\b(salary|pay|compensation) history\b/;

/** Personal data that is never remembered from here, whatever store might seem to fit. */
function excluded(e: Pick<FillReportEntry, "label" | "kind" | "source">): boolean {
  const n = normalizeLabel(e.label);
  return (
    e.source === "eeo" || isEeoLabel(e.label) || DEMOGRAPHIC_RE.test(n) && !/\b(18|eighteen)\b/.test(n) || SECRET_RE.test(n) ||
    isSignatureLabel(e.label) || isSignatureDateLabel(e.label) || isSignatureBlockLabel(e.label) || isOneTimeCodeLabel(e.label) ||
    e.kind === "password" || e.kind === "file" || e.kind === "checkbox" || isFollowUpLabel(e.label) || isAboutAnotherParty(e.label) ||
    ackCategories({ label: e.label }).length > 0 || PAST_PAY_RE.test(n) ||
    /\b(convict\w*|felony|criminal|disab\w*|health|medical|social security|passport|birth ?date|date of birth)\b/.test(n)
  );
}

/** The saved job whose panel this is, by the employer name the same panel holds. Null unless exactly one matches. */
function jobOf(label: string, all: readonly FillReportEntry[], resume: ResumeData): string | null {
  const index = ENTRY_RE.exec(label)?.[1];
  if (!index) return null;
  const names = all.filter((e) => ENTRY_RE.exec(e.label)?.[1] === index && /^(company|employer)( name)?\b/i.test(e.label) && e.value);
  const wanted = new Set(names.map((e) => companyKey(e.value ?? "")).filter(Boolean));
  if (wanted.size !== 1) return null;
  const jobs = resume.work.filter((w) => wanted.has(companyKey(w.company)));
  return jobs.length === 1 ? employerKey(jobs[0]!) : null;
}

function educationIndex(label: string, s: SaveSources): number {
  const n = normalizeLabel(label);
  const named = s.resume.education.flatMap((e, i) => (n.includes(normalizeLabel(e.institution)) ? [i] : []));
  if (named.length === 1) return named[0]!;
  // Else the one the mapper itself reads.
  const a = buildCandidateAnswers(s.resume, s.preferences, s.common);
  return s.resume.education.findIndex((e) => e.institution.trim() === a.school && (e.endDate || undefined) === a.educationEnd);
}

/** Where this question's answer would be kept; null = nowhere, so nothing is offered. */
export function saveTargetFor(e: FillReportEntry, all: readonly FillReportEntry[], s: SaveSources): SaveTarget | null {
  if (excluded(e)) return null;
  const n = normalizeLabel(e.label);
  if (ENTRY_RE.test(e.label)) {
    const field = employerDetailField(e.label);
    const key = field ? jobOf(e.label, all, s.resume) : null;
    return field && field !== "addressLine2" && key ? { store: "employer", key, field } : null;
  }
  if (isPostalCodeLabel(e.label)) return { store: "postalCode" };
  const rule = ruleNameFor(e);
  if (rule === "degree" && e.options?.some((o) => degreeName(o))) {
    const education = educationIndex(e.label, s);
    return education < 0 ? null : { store: "degree", education };
  }
  if (rule === "gpa" || rule === "educationDate" || rule === "graduationDate") {
    const education = educationIndex(e.label, s);
    if (education < 0) return null;
    if (rule === "gpa") return /\b(high school|major|minimum|at least|above|below)\b/.test(n) ? null : { store: "gpa", education };
    const start = /\b(start|began|from|enrol\w*)\b/.test(n);
    const end = /\b(end|graduat\w*|completion|complete)\b/.test(n);
    return start !== end ? { store: "eduDate", education, which: start ? "startDate" : "endDate" } : null;
  }
  const part = homeAddressPart(e.label);
  const id = part ?? catalogIdFor(e);
  const entry = id ? catalogEntry(id) : undefined;
  if (!entry || NEVER_IDS.has(entry.id) || !PLAIN_INPUTS.has(entry.input)) return null;
  if (entry.store === "private" && !part) return null;
  // Which of the two sponsorship facts it is gets settled from the wording and the answer (planSave).
  const both = /^needsSponsorship/.test(entry.id);
  return { store: "setup", ids: both ? ["needsSponsorshipNow", "needsSponsorshipFuture"] : [entry.id] };
}

/** What is stored there now, in words. Null = empty: the stop is a gap in the profile. */
export function currentValue(target: SaveTarget, s: SaveSources): string | null {
  if (target.store === "postalCode") return s.resume.basics.location.postalCode?.trim() || null;
  if (target.store === "gpa") return s.resume.education[target.education]?.gpa?.trim() || null;
  if (target.store === "eduDate") return s.resume.education[target.education]?.[target.which] || null;
  if (target.store === "degree") return s.resume.education[target.education]?.degree?.trim() || null;
  if (target.store === "employer") return s.facts.employers.find((x) => x.key === target.key)?.[target.field]?.trim() || null;
  const values = target.ids.map((id) => {
    const entry = catalogEntry(id);
    return entry ? (savedValue(entry, s)?.values.join(", ") ?? null) : null;
  });
  return values.every((v) => v !== null) ? values[0] ?? null : null;
}

const fold = (v: string): string => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** YYYY-MM, or YYYY-MM-DD, from the shapes a date is typed in; null otherwise. */
function isoDate(v: string): { month: string; day: string | null } | null {
  const t = v.trim();
  let m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(t);
  if (m) return { month: `${m[1]}-${m[2]}`, day: m[3] ? t : null };
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) return { month: `${m[3]}-${m[1]!.padStart(2, "0")}`, day: `${m[3]}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}` };
  m = /^(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) return { month: `${m[2]}-${m[1]!.padStart(2, "0")}`, day: null };
  m = /^([A-Za-z]+)\.? (?:(\d{1,2}), )?(\d{4})$/.exec(t);
  const at = m ? ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[1]!.slice(0, 3).toLowerCase()) : -1;
  if (!m || at < 0) return null;
  const month = `${m[3]}-${String(at + 1).padStart(2, "0")}`;
  return { month, day: m[2] ? `${month}-${m[2].padStart(2, "0")}` : null };
}

/** What would be written: the posted text for each store. Null = this answer does not fit there. */
export type SaveWrite = { target: SaveTarget; value: string; setup?: { id: string; posted: string }[] };

/** The sources as they would read after saving `posted` under `entry`. */
function withAnswer(s: SaveSources, entry: CatalogEntry, value: unknown): SaveSources {
  if (entry.store === "common") return { ...s, common: { ...s.common, [entry.id]: value } };
  if (entry.store === "facts") return { ...s, facts: { ...s.facts, [entry.id]: value } };
  if (entry.store === "private") return { ...s, private: { ...s.private, [entry.id]: value } };
  const key = entry.id === "salaryMin" ? "salaryExpectation" : entry.id;
  return { ...s, preferences: { ...s.preferences, [key]: entry.id === "salaryMin" ? { min: value as number, currency: s.preferences.salaryExpectation?.currency ?? "USD" } : value } };
}

/** Does the mapper, reading these sources, give this question what the user typed? */
function readsBack(e: FillReportEntry, s: SaveSources, typed: string): boolean {
  const answers = buildCandidateAnswers(s.resume, s.preferences, s.common, { facts: s.facts, private: s.private, grants: s.grants ?? {} });
  const result = mapField(
    // The mapper writes dates into text boxes only; the answer is the same.
    { key: "save", label: e.label, kind: (e.kind === "date" ? "text" : e.kind) as FieldKind, required: e.required, ...(e.options ? { options: e.options } : {}) },
    answers,
  );
  if (result.kind !== "VALUE") return false;
  const got = Array.isArray(result.value) ? result.value : [result.value === true ? "Yes" : String(result.value)];
  const date = isoDate(typed)?.day;
  return got.some((g) => fold(g) === fold(typed) || (date !== undefined && date !== null && isoDate(g)?.day === date));
}

/** "Sponsorship now or in the future": one wording about two saved facts. */
export const COMBINED_RE = /\bat any point\b|\bmaintain\b|\b(now|current\w*)\b.*\bfuture\b|\bfuture\b.*\b(now|current\w*)\b/;

/** What the fillers' mapper puts in this field, as one of its options where it has them. */
export function mappedValues(
  field: { label: string; kind: string; required: boolean; options?: readonly string[] | undefined },
  answers: CandidateAnswers,
): string[] | null {
  const kind = (field.kind === "date" ? "text" : field.kind === "yesno" ? "radio" : field.kind) as FieldKind;
  const options = field.options ? [...field.options] : field.kind === "yesno" ? ["Yes", "No"] : undefined;
  const result = mapField({ key: "deck", label: field.label, kind, required: field.required, ...(options ? { options } : {}) }, answers);
  if (result.kind !== "VALUE") return null;
  if (Array.isArray(result.value)) return result.value.length > 0 ? [...result.value] : null;
  if (typeof result.value === "boolean") {
    const at = options ? matchYesNoOption(options, result.value) : null;
    return options ? (at === null ? null : [at]) : [result.value ? "Yes" : "No"];
  }
  if (!options || options.length === 0) return [result.value];
  const at = chooseSelectOption(field.label, options, result.value, result);
  return at === null ? null : [options[at]!];
}

/** What the fillers' mapper would put in this field from these sources. */
export function formAnswer(e: FillReportEntry, s: SaveSources): string[] | null {
  return mappedValues(e, buildCandidateAnswers(s.resume, s.preferences, s.common, { facts: s.facts, private: s.private, grants: s.grants ?? {} }));
}

/**
 * `formAnswer`, for judging what a question means before anything is saved: a choice whose options were not read is
 * taken for the plain yes / no or list it may be.
 */
export function answerIfSaved(e: FillReportEntry, s: SaveSources): string[] | null {
  const choice = e.kind === "select" || e.kind === "radio" || e.kind === "yesno";
  return formAnswer(choice && !e.options?.length ? { ...e, kind: "combobox" } : e, s);
}

export function planSave(e: FillReportEntry, target: SaveTarget, values: readonly string[], s: SaveSources): SaveWrite | null {
  if (values.length !== 1) return null;
  const typed = values[0]!.trim();
  if (!typed) return null;
  if (target.store === "gpa") return /^\d(\.\d{1,3})?$/.test(typed) && Number(typed) <= 5 ? { target, value: typed } : null;
  if (target.store === "degree") {
    // Only a degree of its own name, at the level already saved: never a change of level from a form's option.
    const saved = s.resume.education[target.education]?.degree?.trim();
    const level = degreeHints(typed)?.[0];
    return degreeName(typed) && level && (!saved || degreeHints(saved)?.[0] === level) ? { target, value: typed } : null;
  }
  if (target.store === "eduDate") {
    const date = isoDate(typed);
    return date ? { target, value: date.month } : null;
  }
  if (target.store === "postalCode") return /^[A-Za-z0-9][A-Za-z0-9 -]{2,11}$/.test(typed) ? { target, value: typed } : null;
  if (target.store === "employer") return typed.length <= 500 ? { target, value: typed } : null;

  const options = target.ids.map((id) => {
    const entry = catalogEntry(id)!;
    let candidates: string[];
    if (entry.input === "yesno" || entry.input === "onlyYes") candidates = /^(yes|no)\b/i.test(typed) ? ["yes", "no"] : [];
    else if (entry.input === "choice") candidates = (entry.options ?? []).map((o) => o.value);
    else if (entry.input === "date") candidates = [isoDate(typed)?.day ?? ""];
    else if (entry.input === "number") candidates = /^\$?\s*[\d,]+(\.00)?$/.test(typed) ? [typed.replace(/\.00$|[$,\s]/g, "")] : [];
    else candidates = [typed];
    return candidates.flatMap((posted) => {
      const parsed = posted ? parseSetupAnswer(entry, [posted]) : null;
      return parsed?.ok && parsed.value !== undefined ? [{ entry, posted, value: parsed.value }] : [];
    });
  });
  type Option = (typeof options)[number][number];
  const reads = (chosen: readonly Option[]) => readsBack(e, chosen.reduce((next, c) => withAnswer(next, c.entry, c.value), s), typed);
  /** The one set that fits; where several do, the one whose options are worded as the answer. */
  const only = (sets: Option[][]): Option[] | null => {
    const good = sets.filter(reads);
    const worded = good.filter((set) => set.every((c) => fold(c.entry.options?.find((o) => o.value === c.posted)?.label ?? "") === fold(typed)));
    return worded.length === 1 ? worded[0]! : good.length === 1 ? good[0]! : null;
  };
  const singles = options.flatMap((list) => list.map((c) => [c]));
  let chosen: Option[] | null;
  const n = normalizeLabel(e.label);
  if (options.length === 2 && COMBINED_RE.test(n)) {
    // "Sponsorship now or in the future": a No says both are no. A Yes does not say which, so nothing is saved.
    const [first = [], second = []] = options;
    const no = [first.find((c) => c.posted === "no"), second.find((c) => c.posted === "no")].flatMap((c) => (c ? [c] : []));
    chosen = no.length === 2 ? only([no]) : null;
  } else chosen = only(singles);
  if (!chosen) return null;
  return { target: { store: "setup", ids: chosen.map((c) => c.entry.id) }, value: typed, setup: chosen.map((c) => ({ id: c.entry.id, posted: c.posted })) };
}

/** A short name for the place, for "Replace your saved ...?". */
export function targetName(target: SaveTarget): string {
  if (target.store === "gpa") return "GPA";
  if (target.store === "degree") return "degree";
  if (target.store === "eduDate") return target.which === "startDate" ? "school start date" : "school end date";
  if (target.store === "postalCode") return "ZIP code";
  if (target.store === "employer") return target.field === "reasonForLeaving" ? "reason for leaving" : "employer address";
  return "answer";
}
