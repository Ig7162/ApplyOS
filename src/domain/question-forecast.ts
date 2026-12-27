/**
 * "Questions coming up": which questions a form on this site will probably leave to the user, guessed from their own
 * past run reports, so they can answer before the run gets there. Pure. Labels only, never values.
 */
import type { CandidateAnswers } from "./candidate-answers";
import { companyKey } from "./company-match";
import type { FillReportEntry } from "./fill-report";
import { openToUser } from "./fill-recheck";
import { mapField, normalizeLabel, type FieldKind } from "./form-field-mapping";
import { detectAts } from "./job-url";
import { isOneTimeCodeLabel, isSignatureBlockLabel, isUnlabelledField, scrubLabel } from "./label-safety";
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

const SHARED_HOSTS: ReadonlyArray<[RegExp, string]> = [
  [/^jobs\.ashbyhq\.com$/, "ashby"],
  [/^jobs(\.eu)?\.lever\.co$/, "lever"],
  [/^(job-boards|boards)(\.eu)?\.greenhouse\.io$/, "greenhouse"],
];

/** The company board on a host many companies share; undefined for a host of its own, null when the link names none. */
export function boardSlug(url: string): { ats: string; slug: string | null } | undefined {
  const host = hostOf(url);
  const ats = SHARED_HOSTS.find(([re]) => host !== null && re.test(host))?.[1];
  if (!ats) return undefined;
  const { pathname, searchParams } = new URL(url);
  const first = pathname.split("/").find(Boolean);
  const slug = first === "embed" ? searchParams.get("for") : first;
  return { ats, slug: slug ? slug.toLowerCase() : null };
}

/** How close a past job link is to this one. Null = tells nothing about it. "host" = the same company's site or board. */
export function siteMatch(targetUrl: string, pastUrl: string): "host" | "ats" | null {
  const target = hostOf(targetUrl);
  const past = hostOf(pastUrl);
  if (!target || !past) return null;
  const a = boardSlug(targetUrl);
  const b = boardSlug(pastUrl);
  if (a || b) {
    if (a && b && a.ats === b.ats && a.slug !== null && a.slug === b.slug) return "host";
  } else if (target === past) return "host";
  const ats = detectAts(new URL(targetUrl));
  return ats !== null && ats === detectAts(new URL(pastUrl)) ? "ats" : null;
}

export const MAX_ATS_FORECAST = 4;

/** Wording that ties a question to one employer or job, so another company will not ask it. */
const JOB_SPECIFIC_RE =
  /\bwhy\b|\bwhat (excites|interests|draws|attracts|motivates)\b|\b(llms?|large language models?|gen ?ai|generative ai|ai|artificial intelligence|machine learning|agentic)\b|\b(our|this (role|position|job|team|company))\b|\b(the )?posting\b/;

/** Every name a label could be naming, however it is spaced ("Shield AI" / "shieldai"). */
function namedKeys(labelKey: string): string[] {
  const words = labelKey.split(" ");
  const keys = new Set(words.flatMap((_, i) => [1, 2, 3, 4].map((n) => companyKey(words.slice(i, i + n).join(" ")))));
  return [...keys].filter((key) => key.length >= 3);
}

/** What one past entry says, whatever the job it is read for. Null = it is never forecast. */
interface EntryFacts {
  labelKey: string;
  formKey: string;
  names: string[];
  jobSpecific: boolean;
}

function factsOf(entry: PastEntry): EntryFacts | null {
  // "you": it was left to the user, who then filled it in.
  if (!openToUser(entry) || entry.kind === "file" || isOneTimeCodeLabel(entry.label) || isUnlabelledField(entry.label) || isSignatureBlockLabel(entry.label)) return null;
  const labelKey = normalizeLabel(scrubLabel(entry.label));
  if (labelKey === "") return null;
  return { labelKey, formKey: normalizeLabel(entry.label), names: namedKeys(labelKey), jobSpecific: JOB_SPECIFIC_RE.test(labelKey) };
}

/**
 * Shared between the targets of one reading of the history: each label is worked out once, not once per job. Good for
 * one history and one set of answers per profile only.
 */
export class ForecastMemo {
  private readonly entries = new Map<PastEntry, EntryFacts | null>();
  private readonly profile = new Map<CandidateAnswers, Map<string, boolean>>();

  facts(entry: PastEntry): EntryFacts | null {
    let found = this.entries.get(entry);
    if (found === undefined) this.entries.set(entry, (found = factsOf(entry)));
    return found;
  }

  answered(entry: PastEntry, answers: CandidateAnswers): boolean {
    let of = this.profile.get(answers);
    if (!of) this.profile.set(answers, (of = new Map()));
    const key = `${entry.kind}|${entry.required}|${entry.label}`;
    let known = of.get(key);
    if (known === undefined) of.set(key, (known = profileAnswers(entry, answers)));
    return known;
  }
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
  memo?: ForecastMemo;
}): ForecastQuestion[] {
  const memo = input.memo ?? new ForecastMemo();
  const company = companyKey(input.target.company);
  const targetSlug = boardSlug(input.target.jobUrl)?.slug ?? "";
  // Every other employer in the history, by name and by board.
  const others = new Set([...new Set(input.history.flatMap((r) => [r.company, boardSlug(r.jobUrl)?.slug ?? ""]))].map(companyKey));
  others.delete(company);
  others.delete(companyKey(targetSlug));
  const found = new Map<string, { entry: PastEntry; match: "host" | "ats"; seen: Set<string>; order: number }>();
  for (const report of input.history) {
    const match = siteMatch(input.target.jobUrl, report.jobUrl);
    if (!match) continue;
    for (const entry of report.entries) {
      const facts = memo.facts(entry);
      if (!facts || input.exclude?.has(facts.formKey)) continue;
      // A question naming another employer will not be asked here.
      if (facts.names.some((key) => others.has(key))) continue;
      if (match === "ats" && facts.jobSpecific) continue;
      const { labelKey } = facts;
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
    if (input.answers && memo.answered(entry, input.answers)) return [];
    const base = { label: scrubLabel(entry.label), labelKey, match };
    const question: ForecastQuestion = answerable
      ? { ...base, answerable: true, kind: kind.data }
      : { ...base, answerable: false, kind: entry.kind };
    return [{ question, times: f.seen.size, order: f.order }];
  });

  const sorted = questions.sort(
      (a, b) =>
        Number(b.question.match === "host") - Number(a.question.match === "host") ||
        Number(b.question.answerable) - Number(a.question.answerable) ||
        b.times - a.times ||
        a.order - b.order,
    )
    .map((q) => q.question);
  const otherSites = new Set(sorted.filter((q) => q.match === "ats").slice(0, MAX_ATS_FORECAST));
  return sorted.filter((q) => q.match === "host" || otherSites.has(q)).slice(0, MAX_FORECAST);
}
