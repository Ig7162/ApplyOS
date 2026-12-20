import type { CandidateAnswers } from "./candidate-answers";

/**
 * Pure mapping from a form field (as read from the page) to the answer we may give. No Playwright, no I/O.
 *
 * Rules of the game:
 * - Only answer from the candidate's own data. Anything else is NEEDS_HUMAN (required) or SKIP (optional).
 * - A select/radio answer must be one of the options the form offers. Never invent an option.
 * - EEO/demographic questions are never answered here.
 */

export type FieldKind = "text" | "textarea" | "email" | "tel" | "url" | "select" | "combobox" | "checkbox" | "radio" | "file" | "unknown";

export interface FieldDescriptor {
  /** Opaque, stable id of the field within one page (the worker uses its CSS selector). */
  key: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  /** Visible option texts for select/radio. Comboboxes do not know theirs until opened. */
  options?: string[];
}

export type NeedsHumanReason =
  | "NO_ANSWER" // we hold no value for this question
  | "NO_MATCHING_OPTION" // we have a value but the form does not offer a matching option
  | "UNKNOWN_QUESTION" // no rule recognizes this question
  | "UNSUPPORTED_FIELD" // consent boxes, file uploads other than the resume, and so on
  | "EEO"; // demographic question that is (unusually) required: the human chooses

export type MappingResult =
  | { kind: "VALUE"; value: string | boolean | string[]; /** Extra words the chosen combobox option must contain (e.g. the state). */ hints?: string[] }
  | { kind: "FILE"; which: "resume" }
  | { kind: "SKIP" }
  | { kind: "NEEDS_HUMAN"; reason: NeedsHumanReason };

/** Lowercase, drop asterisks and "(required)", turn punctuation into spaces, collapse whitespace. */
export function normalizeLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/\(\s*required\s*\)/g, " ")
    .replace(/[*\u2731]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const YES = new Set(["yes", "y", "true"]);
const NO = new Set(["no", "n", "false"]);

function uniqueOrNull<T>(items: T[]): T | null {
  return items.length === 1 ? items[0] : null;
}

/** Picks the option for a yes/no answer ("Yes", "Yes, I am", "No", "No, I do not ..."). Null unless exactly one fits. */
export function matchYesNoOption(options: string[], yes: boolean): string | null {
  const set = yes ? YES : NO;
  const lead = yes ? /^yes\s*([,.:;(\-\u2013\u2014]|$)/i : /^no\s*([,.:;(\-\u2013\u2014]|$)/i;
  // "No preference" must not count as "No": a long form needs punctuation right after the word.
  const hits = options.filter((o) => set.has(normalizeLabel(o)) || lead.test(o.trim()));
  return uniqueOrNull(hits);
}

/** Exact (normalized) match first, then a unique whole-word containment. Null when there is no single clear match. */
export function matchOption(options: string[], candidates: string[]): string | null {
  const wanted = candidates.map(normalizeLabel).filter(Boolean);
  if (wanted.length === 0) return null;
  const exact = options.filter((o) => wanted.includes(normalizeLabel(o)));
  if (exact.length >= 1) return exact[0];
  const contains = options.filter((o) => {
    const padded = ` ${normalizeLabel(o)} `;
    return wanted.some((w) => padded.includes(` ${w} `));
  });
  return uniqueOrNull(contains);
}

/**
 * For comboboxes: given the option texts visible after typing `wanted`, pick one. Exact match, else a unique option that
 * starts with `wanted` and contains every hint (so "Wilmington" + "NC" cannot pick Wilmington, Delaware).
 */
export function chooseComboboxOption(optionTexts: string[], wanted: string, hints: string[] = []): number | null {
  const w = normalizeLabel(wanted);
  if (!w) return null;
  const norm = optionTexts.map(normalizeLabel);
  const exact = norm.flatMap((n, i) => (n === w ? [i] : []));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const hs = hints.map(normalizeLabel).filter(Boolean);
  const starts = norm.flatMap((n, i) => (n.startsWith(`${w} `) && hs.every((h) => ` ${n} `.includes(` ${h} `)) ? [i] : []));
  return starts.length === 1 && hs.length > 0 ? starts[0] : null;
}

// ---------- rules ----------

type RuleAnswer = { text: string; alt?: string[]; hints?: string[] } | { yesNo: boolean } | undefined;
interface Rule {
  name: string;
  test: (n: string, f: FieldDescriptor) => boolean;
  answer: (n: string, f: FieldDescriptor, a: CandidateAnswers) => RuleAnswer;
}

const TEXT_KINDS: ReadonlySet<FieldKind> = new Set(["text", "textarea", "email", "tel", "url"]);
const EEO_RE =
  /\b(gender|gender identity|race|racial|ethnic\w*|hispanic|latino|latina|latinx|veteran|disabilit\w*|sexual orientation|transgender|demographic|self identif\w*|protected class)\b/;
const US_RE = /\b(united states|u s a|u s|usa|us)\b/;

const text = (v: string | undefined): RuleAnswer => (v ? { text: v } : undefined);
const yesNo = (v: boolean | undefined): RuleAnswer => (v === undefined ? undefined : { yesNo: v });

function countryCandidates(country: string): string[] {
  const n = normalizeLabel(country);
  if (["us", "usa", "u s", "u s a", "united states", "united states of america"].includes(n)) {
    return ["United States", "United States of America", "USA", "US", "U.S."];
  }
  return [country];
}

const RULES: Rule[] = [
  { name: "firstName", test: (n) => /\b(first name|given name|preferred name|preferred first name)\b/.test(n), answer: (_n, _f, a) => text(a.firstName) },
  { name: "lastName", test: (n) => /\b(last name|surname|family name)\b/.test(n), answer: (_n, _f, a) => text(a.lastName) },
  { name: "fullName", test: (n) => /^(your |legal )?name$|\b(full name|legal name)\b/.test(n), answer: (_n, _f, a) => text(a.fullName) },
  { name: "email", test: (n) => /\be ?mail\b/.test(n), answer: (_n, _f, a) => text(a.email) },
  { name: "phone", test: (n) => /\b(phone|mobile|cell|telephone)\b/.test(n), answer: (_n, _f, a) => text(a.phone) },
  { name: "linkedin", test: (n) => /\blinkedin\b/.test(n), answer: (_n, _f, a) => text(a.linkedinUrl) },
  { name: "github", test: (n) => /\bgithub\b/.test(n), answer: (_n, _f, a) => text(a.githubUrl) },
  { name: "portfolio", test: (n) => /\bportfolio\b/.test(n), answer: (_n, _f, a) => text(a.portfolioUrl ?? a.websiteUrl) },
  { name: "website", test: (n) => /\b(website|personal site|personal url|homepage|web site)\b/.test(n), answer: (_n, _f, a) => text(a.websiteUrl ?? a.portfolioUrl) },
  {
    name: "currentCompany",
    test: (n) => /\b(current|present|most recent|latest) (company|employer|organi[sz]ation)\b/.test(n),
    answer: (_n, _f, a) => text(a.currentCompany),
  },
  {
    name: "currentTitle",
    test: (n) => /\b(current|present|most recent|latest) (job |role |position )?title\b|\bcurrent (role|position)\b/.test(n),
    answer: (_n, _f, a) => text(a.currentTitle),
  },
  {
    name: "city",
    test: (n) => /\blocation\b.*\bcity\b|\bcity\b.*\blocation\b/.test(n) || (/\bcity\b/.test(n) && n.split(" ").length <= 4),
    answer: (_n, _f, a) => (a.city ? { text: a.city, hints: a.region ? [a.region] : [] } : undefined),
  },
  {
    name: "location",
    test: (n) => /^(current |your )?location$|\bwhere are you (currently )?(located|based)\b/.test(n),
    answer: (_n, f, a) => {
      if (!a.city) return undefined;
      const hints = a.region ? [a.region] : [];
      // A free-text box gets "City, Region"; an autocomplete is searched by city and checked against the region.
      return f.kind === "combobox" ? { text: a.city, hints } : { text: [a.city, a.region].filter(Boolean).join(", ") };
    },
  },
  {
    name: "region",
    test: (n) => /^(state|province|state province|state or province|region)( of residence)?$/.test(n),
    answer: (_n, _f, a) => text(a.region),
  },
  {
    name: "country",
    test: (n) => /^country( of residence)?$|\bcountry of residence\b/.test(n),
    answer: (_n, _f, a) => (a.country ? { text: countryCandidates(a.country)[0], alt: countryCandidates(a.country) } : undefined),
  },
  { name: "postalCode", test: (n) => /\b(postal code|zip|zip code|postcode)\b/.test(n), answer: (_n, _f, a) => text(a.postalCode) },
  {
    name: "sponsorship",
    test: (n) => /\bsponsor(ship)?\b|\bvisa\b/.test(n),
    // Negated or combined questions ("able to work without sponsorship", "authorized ... and require sponsorship") are ambiguous.
    answer: (n, _f, a) => (/\b(without|not|unable|no need)\b|\bauthori[sz]ed\b/.test(n) ? undefined : yesNo(a.requiresSponsorship)),
  },
  {
    name: "workAuthorization",
    test: (n) => /\bauthori[sz]ed to work\b|\blegally (eligible|entitled|authori[sz]ed)\b|\beligible to work\b|\bright to work\b/.test(n),
    // Only answer for the United States: that is what the stored authorization describes.
    answer: (n, _f, a) => {
      if (/\bnot\b/.test(n)) return undefined;
      const namesCountry = /\bwork in\b|\bto work (in|within)\b/.test(n);
      if (namesCountry && !US_RE.test(n)) return undefined;
      return yesNo(a.authorizedToWorkInUS);
    },
  },
  { name: "relocation", test: (n) => /\brelocat/.test(n), answer: (_n, _f, a) => yesNo(a.willingToRelocate) },
  {
    name: "startDate",
    test: (n) => /\b(earliest )?start date\b|\bavailable to start\b|\bwhen can you start\b|\bavailability\b/.test(n),
    answer: (_n, f, a) => (TEXT_KINDS.has(f.kind) ? text(a.earliestStartDate) : undefined),
  },
  {
    name: "salary",
    test: (n) => /\b(salary|compensation|pay expectations?)\b/.test(n),
    answer: (_n, f, a) => (TEXT_KINDS.has(f.kind) && a.salaryMin !== undefined ? { text: String(a.salaryMin) } : undefined),
  },
  {
    name: "source",
    test: (n) => /\bhow did you (hear|find|learn)\b|\bwhere did you (hear|find|learn)\b|\bhow you heard\b/.test(n),
    answer: (_n, f) => {
      const options = f.options ?? [];
      const pick = (needle: string) => options.find((o) => normalizeLabel(o).includes(needle));
      const chosen = pick("job board") ?? pick("other") ?? pick("website");
      return chosen ? { text: chosen } : undefined;
    },
  },
  { name: "school", test: (n) => /\b(school|university|college|institution)\b/.test(n) && !/\bhigh school\b/.test(n), answer: (_n, _f, a) => text(a.school) },
  { name: "degree", test: (n) => /\bdegree\b/.test(n), answer: (_n, _f, a) => text(a.degree) },
];

// ---------- mapping ----------

const needsHuman = (reason: NeedsHumanReason): MappingResult => ({ kind: "NEEDS_HUMAN", reason });

function unanswered(f: FieldDescriptor, reason: NeedsHumanReason): MappingResult {
  return f.required ? needsHuman(reason) : { kind: "SKIP" };
}

function resolveAnswer(f: FieldDescriptor, ans: NonNullable<RuleAnswer>): MappingResult {
  const hasOptions = f.options !== undefined && f.options.length > 0;
  const choiceKind = f.kind === "select" || f.kind === "radio";

  if ("yesNo" in ans) {
    if (choiceKind) {
      const o = hasOptions ? matchYesNoOption(f.options ?? [], ans.yesNo) : null;
      return o ? { kind: "VALUE", value: o } : unanswered(f, "NO_MATCHING_OPTION");
    }
    if (TEXT_KINDS.has(f.kind) || f.kind === "combobox") return { kind: "VALUE", value: ans.yesNo ? "Yes" : "No" };
    return unanswered(f, "UNSUPPORTED_FIELD");
  }

  if (choiceKind) {
    const o = hasOptions ? matchOption(f.options ?? [], [ans.text, ...(ans.alt ?? [])]) : null;
    return o ? { kind: "VALUE", value: o } : unanswered(f, "NO_MATCHING_OPTION");
  }
  if (TEXT_KINDS.has(f.kind) || f.kind === "combobox") {
    return { kind: "VALUE", value: ans.text, ...(ans.hints && ans.hints.length > 0 ? { hints: ans.hints } : {}) };
  }
  return unanswered(f, "UNSUPPORTED_FIELD");
}

export function mapField(field: FieldDescriptor, answers: CandidateAnswers): MappingResult {
  const n = normalizeLabel(field.label);

  if (field.kind === "file") {
    if (/\b(resume|cv|curriculum vitae)\b/.test(n)) return { kind: "FILE", which: "resume" };
    return unanswered(field, "UNSUPPORTED_FIELD"); // cover letter and other attachments are never invented
  }
  // Consent / acknowledgement boxes and anything we cannot model are the human's to tick.
  if (field.kind === "checkbox" || field.kind === "unknown") return unanswered(field, "UNSUPPORTED_FIELD");
  if (EEO_RE.test(n)) return unanswered(field, "EEO");

  const rule = RULES.find((r) => r.test(n, field));
  if (!rule) return unanswered(field, "UNKNOWN_QUESTION");
  const ans = rule.answer(n, field, answers);
  if (!ans) return unanswered(field, "NO_ANSWER");
  return resolveAnswer(field, ans);
}
