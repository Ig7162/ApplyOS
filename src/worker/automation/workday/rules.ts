import type { CandidateAnswers } from "@/domain/candidate-answers";
import { employerDetailAnswer } from "@/domain/employer-details";
import { mapEeoOptions, type EeoAnswers } from "@/domain/eeo-mapping";
import { chooseSchoolOption, degreeCandidates, degreeHints, isEeoLabel, normalizeLabel, normalizeOptionText, OTHER_SCHOOL_OPTIONS, schoolCandidates, schoolShortNames, type MappingResult, disciplineAlternates } from "@/domain/form-field-mapping";
import { chooseSelectOption } from "@/domain/select-choice";
import { findRegion } from "@/domain/regions";
import type { GenericField, PageScan } from "../generic/scan";
import { mayAcceptTerms } from "../workday-auth";

/**
 * The rules only Workday needs, ahead of the ordinary mapper. Pure. "IGNORE" = leave the field and say nothing about it;
 * null = not a Workday special case, the ordinary rules decide.
 */
export type WorkdayResult = MappingResult | "IGNORE" | null;

type History = NonNullable<CandidateAnswers["history"]>;
type Section = "experience" | "education";

/** The scan adds " (Work Experience 2)" to a label so each is unique: the question itself. */
export const bareLabel = (label: string): string => normalizeLabel(label.replace(/ \((Work Experience|Education) \d+\)$/, ""));

const isNameField = (f: GenericField): boolean => {
  const n = bareLabel(f.label);
  return f.entry?.section === "experience" ? /^(company(?! phone)|employer(?! (phone|address)))/.test(n) : /^(school(?! type)|university|institution|name$)/.test(n);
};
export const entryNameFields = (fields: readonly GenericField[]): GenericField[] => fields.filter((f) => f.entry !== undefined && isNameField(f));

const sameName = (section: Section, onPage: string, saved: string): boolean => {
  if (section === "education" && chooseSchoolOption([onPage], saved) !== null) return true;
  const [a, b] = [normalizeOptionText(onPage), normalizeOptionText(saved)];
  return a !== "" && b !== "" && (a === b || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `));
};

/**
 * Which saved job or school each panel stands for. A panel Workday read from the resume keeps its own (matched by
 * name); the rest get the unused ones in order. A panel left without one is an extra: nothing is written there.
 * `known` holds earlier decisions for this page and is extended.
 */
export function assignEntries(section: Section, panels: ReadonlyArray<{ index: number; name: string }>, history: History, known: Map<number, number>): Map<number, number> {
  const saved = section === "experience" ? history.work.map((w) => w.company) : history.education.map((e) => e.institution);
  const used = new Set(known.values());
  const open = [...panels].sort((a, b) => a.index - b.index).filter((p) => !known.has(p.index));
  for (const p of open) {
    const i = p.name ? saved.findIndex((s, i) => !used.has(i) && sameName(section, p.name, s)) : -1;
    if (i >= 0) {
      known.set(p.index, i);
      used.add(i);
    }
  }
  for (const p of open) {
    if (known.has(p.index)) continue;
    const i = saved.findIndex((_s, i) => !used.has(i));
    if (i >= 0) {
      known.set(p.index, i);
      used.add(i);
    }
  }
  return known;
}

const value = (v: string | undefined, f: GenericField, more: Partial<Extract<MappingResult, { kind: "VALUE" }>> = {}): MappingResult =>
  v ? { kind: "VALUE", value: v, ...more } : unanswered(f);
const unanswered = (f: GenericField): MappingResult => (f.required ? { kind: "NEEDS_HUMAN", reason: "NO_ANSWER" } : { kind: "SKIP" });

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** A saved "YYYY-MM[-DD]" in the shape the box asks for: a month or year list, or MM/YYYY. A day is never made up. */
function dateValue(raw: string | null | undefined, f: GenericField): MappingResult {
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(raw ?? "");
  if (!raw || !m) return value(raw ?? undefined, f);
  const [, year = "", month, day] = m;
  const options = (f.options ?? []).map(normalizeOptionText);
  if (options.length > 0) {
    if (options.filter((o) => /^(19|20)\d\d$/.test(o)).length > options.length / 2) return value(year, f);
    const names = month ? [MONTHS[Number(month) - 1] ?? "", (MONTHS[Number(month) - 1] ?? "").slice(0, 3), month, String(Number(month))] : [];
    const i = options.findIndex((o) => names.includes(o));
    return value(i >= 0 ? f.options?.[i] : undefined, f);
  }
  const shape = f.placeholder?.trim().toLowerCase().replace(/\s+/g, "") ?? "";
  if (/^mm[/.-]yyyy$/.test(shape)) return value(month ? `${month}${shape[2]}${year}` : undefined, f);
  if (shape.includes("dd") && !day) return unanswered(f);
  return value(raw, f);
}

function entryField(f: GenericField, saved: number | undefined, history: History): WorkdayResult {
  const entry = f.entry!;
  const n = bareLabel(f.label);
  // An extra panel: Workday read more from the resume than the profile holds. Never written, never removed.
  if (saved === undefined) return f.filled ? "IGNORE" : unanswered(f);
  if (entry.section === "experience") {
    const job = history.work[saved];
    if (!job) return unanswered(f);
    if (/^(job |position )?title|^position$/.test(n)) return value(job.title, f);
    // Where the employer is, and why the user left, only as saved on /setup for this job: never the candidate's own.
    const detail = employerDetailAnswer(n, job.details);
    if (detail !== null) return detail ? value(detail.value, f, detail.alt.length > 0 ? { alt: detail.alt } : {}) : unanswered(f);
    // Only the name: an employer's phone is not in the history, and never the candidate's.
    if (/^(company|employer)( name)?$/.test(n)) return value(job.company, f);
    if (/^location/.test(n)) return value(job.location, f);
    if (/currently work|current (position|job|role|employer)|\bwork(ing)? here\b/.test(n)) {
      if (f.kind === "checkbox") return job.endDate ? "IGNORE" : { kind: "VALUE", value: true };
      return { kind: "VALUE", value: job.endDate ? "No" : "Yes" };
    }
    if (/^(from|start date|start (month|year))/.test(n)) return dateValue(job.startDate, f);
    // A current job has no end; ticking the box takes the field away.
    if (/^(to\b|end date|end (month|year))/.test(n)) return job.endDate ? dateValue(job.endDate, f) : "IGNORE";
    if (/description|responsibilit|\bduties\b/.test(n)) return value(job.highlights.join("\n"), f);
    return unanswered(f);
  }
  const school = history.education[saved];
  if (!school) return unanswered(f);
  // What kind of school it was, read off the degree: the school's name is no answer to this.
  if (/^school type$/.test(n)) {
    if (/high school|\bged\b/i.test(school.degree ?? "")) return value("High School", f);
    return value(school.degree && degreeHints(school.degree) ? "College" : undefined, f, { alt: ["University", "College/University", "College or University"] });
  }
  if (/^(school|university|institution|name$)/.test(n)) {
    const [first, ...rest] = schoolCandidates(school.institution);
    // A search list shows only what was asked for: short names too, and "Other" once no search found the school (actor.ts).
    if (f.widget === "prompt") return value(first, f, { alt: [...rest, ...schoolShortNames(school.institution), ...OTHER_SCHOOL_OPTIONS], checkIf: [...OTHER_SCHOOL_OPTIONS] });
    return value(first, f, { alt: rest });
  }
  if (/^degree/.test(n)) {
    const hints = school.degree ? [...(degreeCandidates(school.degree) ?? []), school.degree] : [];
    const [first, ...alt] = hints;
    // A list already in hand is judged now: two degrees of the saved level are the user's, and nothing is written.
    if (first && f.options?.length) {
      const at = chooseSelectOption(f.label, f.options, first, { alt, match: "contains" });
      if (at === null && f.options.some((o) => degreeHints(o))) return unanswered(f);
    }
    return value(first, f, { alt, match: "contains" });
  }
  if (/field of study|area of study|^major|^discipline/.test(n)) {
    const field = school.field?.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    const alt = field ? disciplineAlternates(field) : [];
    return value(field, f, { match: "contains", ...(alt.length > 0 ? { alt } : {}) });
  }
  if (/gpa|overall result/.test(n)) return value(school.gpa, f);
  if (/^(first year|from|start)/.test(n)) return dateValue(school.startDate, f);
  if (/^(last year|to\b|end|graduation)/.test(n)) return dateValue(school.endDate, f);
  return unanswered(f);
}

export interface WorkdayFieldContext {
  answers: CandidateAnswers;
  eeo: EeoAnswers | null | undefined;
  step: PageScan["step"];
  /** Saved entry index by panel index, per section (assignEntries). */
  assigned: Readonly<Record<Section, ReadonlyMap<number, number>>>;
}

export function mapWorkdayField(f: GenericField, ctx: WorkdayFieldContext): WorkdayResult {
  const { answers } = ctx;
  const n = bareLabel(f.label);
  if (f.entry) return answers.history ? entryField(f, ctx.assigned[f.entry.section].get(f.entry.index), answers.history) : unanswered(f);

  const selfIdentify = ctx.step === "self_identify" || f.eeoSection === true;
  // The disability form's name, ID and date are never a rule's to fill: generic-filler.ts may sign name and date once
  // the question is answered (domain/disability-signature.ts). The ID is always the user's.
  if (selfIdentify && f.kind !== "checkboxes" && f.kind !== "radio" && /\b(name|date|signature|employee id)\b/.test(n)) return unanswered(f);
  if (selfIdentify && f.kind === "checkboxes" && ctx.eeo && (f.options ?? []).some((o) => /disabilit/i.test(o))) {
    const [pick] = mapEeoOptions("Disability Status", ctx.eeo, f.options ?? []) ?? [];
    return pick ? { kind: "VALUE", value: [pick] } : unanswered(f);
  }
  if (f.kind === "checkbox" && !isEeoLabel(f.label) && mayAcceptTerms(f.label, answers)) return { kind: "VALUE", value: true };

  if (/phone extension|^extension$/.test(n)) return unanswered(f);
  if (/phone device type|^device type$/.test(n)) return { kind: "VALUE", value: "Mobile", alt: ["Cell", "Mobile Phone", "Personal Cell"] };
  const usa = /^(us|usa|u s a?|united states( of america)?)$/.test(normalizeLabel(answers.country ?? ""));
  if (/country (phone )?code|phone country/.test(n)) return value(usa ? "United States of America (+1)" : undefined, f, { alt: ["United States (+1)"] });
  if (/^phone number$/.test(n)) {
    // The country code has its own box.
    return value(usa ? answers.phone?.replace(/^\s*\+1[\s.-]*/, "") : answers.phone, f);
  }
  if (/^state$/.test(n) && answers.region) {
    const region = findRegion(answers.region);
    return region ? { kind: "VALUE", value: region.name, alt: [region.code] } : null;
  }
  return null;
}
