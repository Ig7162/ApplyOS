/**
 * "Questions coming up": which questions a form on this site will probably leave to the user, guessed from their own
 * past run reports, so they can answer before the run gets there. Pure. Labels only, never values.
 */
import type { CandidateAnswers } from "./candidate-answers";
import type { FillReportEntry } from "./fill-report";
import { openToUser } from "./fill-recheck";
import { mapField, normalizeLabel, type FieldKind } from "./form-field-mapping";
import { detectAts } from "./job-url";
import { compatible, isLearnableQuestion, learnedKindSchema, type LearnedAnswer, type LearnedKind } from "./learned-answers";

export const MAX_FORECAST = 12;

export type PastEntry = Pick<FillReportEntry, "label" | "kind" | "required" | "outcome" | "source" | "options">;

/** One past report, newest first in the list given to `forecastQuestions`. */
export interface PastReport {
  applicationId: string;
  jobUrl: string;
  company: string;
  entries: readonly PastEntry[];
}

export type ForecastQuestion = { label: string; labelKey: string; match: "host" | "ats" } & (
  | { answerable: true; kind: LearnedKind }
  /** Never saved or pre-filled: the user does it on the form. */
  | { answerable: false; kind: string }
);

const hostOf = (url: string): string | null => (URL.canParse(url) ? new URL(url).hostname.toLowerCase() : null);

/** How close a past job link is to this one. Null = tells nothing about it. */
export function siteMatch(targetUrl: string, pastUrl: string): "host" | "ats" | null {
  const target = hostOf(targetUrl);
  const past = hostOf(pastUrl);
  if (!target || !past) return null;
  if (target === past) return "host";
  const ats = detectAts(new URL(targetUrl));
  return ats !== null && ats === detectAts(new URL(pastUrl)) ? "ats" : null;
}

/** Would the profile and saved common answers fill it? Options are not known, so a plain text answer counts too. */
export function profileAnswers(e: PastEntry, answers: CandidateAnswers): boolean {
  return [e.kind, "text"].some((kind) => {
    const result = mapField({ key: "forecast", label: e.label, kind: kind as FieldKind, required: e.required }, answers, null);
    return result.kind === "VALUE";
  });
}

export function forecastQuestions(input: {
  target: { jobUrl: string; company: string };
  history: readonly PastReport[];
  learned: readonly LearnedAnswer[];
  answers: CandidateAnswers | null;
  /** normalizeLabel()s already on the form (the current run's report). */
  exclude?: ReadonlySet<string>;
}): ForecastQuestion[] {
  const company = normalizeLabel(input.target.company);
  const found = new Map<string, { entry: PastEntry; match: "host" | "ats"; seen: Set<string>; order: number }>();
  for (const report of input.history) {
    const match = siteMatch(input.target.jobUrl, report.jobUrl);
    if (!match) continue;
    const from = normalizeLabel(report.company);
    for (const entry of report.entries) {
      // "you": it was left to the user, who then filled it in.
      if (!openToUser(entry) || entry.kind === "file") continue;
      const labelKey = normalizeLabel(entry.label);
      if (labelKey === "" || input.exclude?.has(labelKey)) continue;
      // A question naming another employer will not be asked here.
      if (from !== "" && from !== company && ` ${labelKey} `.includes(` ${from} `)) continue;
      const known = found.get(labelKey);
      if (!known) found.set(labelKey, { entry, match, seen: new Set([report.applicationId]), order: found.size });
      else {
        known.seen.add(report.applicationId);
        if (match === "host" && known.match === "ats") Object.assign(known, { entry, match });
      }
    }
  }

  const questions = [...found].flatMap(([labelKey, f]) => {
    const { entry, match } = f;
    const kind = learnedKindSchema.safeParse(entry.kind);
    // A cut-off label could never be matched to the form's question again.
    const answerable = kind.success && !entry.label.endsWith("…") && isLearnableQuestion({ label: entry.label, kind: entry.kind });
    if (answerable && input.learned.some((a) => a.labelKey === labelKey && compatible(a.kind, entry.kind))) return [];
    if (input.answers && profileAnswers(entry, input.answers)) return [];
    const base = { label: entry.label, labelKey, match };
    const question: ForecastQuestion = answerable
      ? { ...base, answerable: true, kind: kind.data }
      : { ...base, answerable: false, kind: entry.kind };
    return [{ question, times: f.seen.size, order: f.order }];
  });

  return questions
    .sort(
      (a, b) =>
        Number(b.question.match === "host") - Number(a.question.match === "host") ||
        Number(b.question.answerable) - Number(a.question.answerable) ||
        b.times - a.times ||
        a.order - b.order,
    )
    .slice(0, MAX_FORECAST)
    .map((q) => q.question);
}
