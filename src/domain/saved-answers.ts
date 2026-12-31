/**
 * Pure rules for the saved ranked preferences (office locations, engineering interests), the earliest start date and the
 * offer deadline: which question it is and which of the form's options answers it. No I/O, and no option is invented.
 */

import { ratingIndex } from "./named-questions";

export type PickSpec =
  | { kind: "location"; ordinal: number; saved: string[]; openToAny: boolean }
  /** One "which office would you prefer" question (no ordinal). */
  | { kind: "office"; saved: string[]; openToAny: boolean }
  | { kind: "engineering"; ordinal: number; saved: string[] }
  /** `start` and `today` are YYYY-MM-DD; `graduation` is YYYY-MM. */
  | { kind: "startDate"; start: string; today: string; graduation?: string }
  /** How much of the time the user can travel; `yes` is what a bare Yes / No question gets. */
  | { kind: "travel"; percent: number; yes?: boolean }
  /** The yearly pay the user asks for, against a list of ranges. */
  | { kind: "payRange"; amount: number }
  /** The user's own rating, 1 to 5, against a list of exactly those five. */
  | { kind: "rating"; level: number }
  /** The saved figure is a yearly one: the option that means yearly, never an hourly or other one. */
  | { kind: "yearlyPay" };

export interface OfferDeadlineAnswer {
  hasDeadline: boolean;
  date?: string;
  note?: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2027-01-04" -> "January 4, 2027". Text that is not an ISO date is returned unchanged. */
export function formatLongDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${month} ${Number(m[3])}, ${m[1]}` : iso;
}

export function offerDeadlineText(d: OfferDeadlineAnswer): string {
  if (!d.hasDeadline) return "No";
  const head = d.date ? `Yes \u2014 ${formatLongDate(d.date)}` : "Yes";
  return d.note ? `${head}. ${d.note}` : head;
}

const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const holds = (haystack: string, needle: string): boolean => ` ${haystack} `.includes(` ${needle} `);

// ---------- which question (labels are already normalized) ----------

const ORDINALS: ReadonlyArray<[RegExp, number]> = [
  [/\b(first|1st|top)\b/, 1],
  [/\b(second|2nd)\b/, 2],
  [/\b(third|3rd)\b/, 3],
];

/** The last "first/second/third" next to "preference" or "choice" (or leading the location wording). */
function ordinalOf(n: string): number | null {
  const hits = [...n.matchAll(/\b(first|1st|second|2nd|third|3rd)\b(?= (\w+ ){0,3}(preference|choice)\b)/g)];
  const word = hits.at(-1)?.[1] ?? /\b(first|1st|second|2nd|third|3rd)\b.*\blocation preference\b|\blocation preference\b.*\b(first|second|third)\b/.exec(n)?.slice(1).find(Boolean);
  if (word === undefined) return /\btop (\w+ )?location preference\b/.test(n) ? 1 : null;
  return ORDINALS.find(([re]) => re.test(word))?.[1] ?? null;
}

const OPEN_ENDED_RE = /^(why|how|describe|tell|explain|is|are|do|does|would|will|can|have)\b/;
const LOCATION_RE = /\blocation preferences?\b|\bpreference\b.*\boffice location\b|\bpreferred (office|work )?locations?\b|\bpreferred office\b/;
/** "Which office would you prefer to work from?", "Which of these office locations would you prefer?" */
const WHICH_OFFICE_RE =
  /\b(which|what)\b.*\b(offices?|locations?)\b.*\b(would|do|will) you (most )?prefer\b|\b(offices?|locations?)\b.*\bprefer to (work (from|in|out of|at)|be based)\b/;
const NOT_LOCATION_RE = /\b(days?|schedule|relocat\w*)\b/;
/** "Select all locations you would be open to", "Which office would you like to be considered for", "... willing to relocate to". */
const OPEN_OFFICES_RE =
  /^(please )?(select|choose|check|which|what)\b.*\b(offices?|locations?|cities)\b.*\b(open to|willing to (work|relocate|be)|like to be considered|(be )?considered for|able to work)\b/;
const NOT_OPEN_OFFICES_RE = /\b(days?|schedule|country|countries)\b/;
const ENGINEERING_RE =
  /\bengineer(ing)? (profile|preferences?)\b|\b(technical|engineering) (domains?|areas?)\b.*\binterest\w*|\btech(nical|nology)? stack\b.*\binterest\w*|\barchetype\b.*\balign\w*|\b(types?|areas?|kinds?) of (software )?engineering\b.*\binterest\w*|\bengineering (interests?|focus areas?)\b/;

export type RankedTopic = "location" | "engineering";

/** `open`: asks for every place the candidate would accept, not only the preferred ones. */
export function classifyRanked(n: string): { topic: RankedTopic; ordinal: number | null; open?: true } | null {
  if (OPEN_ENDED_RE.test(n)) return null;
  if (OPEN_OFFICES_RE.test(n) && !NOT_OPEN_OFFICES_RE.test(n)) return { topic: "location", ordinal: null, open: true };
  if (ENGINEERING_RE.test(n)) return { topic: "engineering", ordinal: ordinalOf(n) };
  if ((LOCATION_RE.test(n) || WHICH_OFFICE_RE.test(n)) && !NOT_LOCATION_RE.test(n)) return { topic: "location", ordinal: ordinalOf(n) };
  return null;
}

const COUNT_WORDS = ["one", "two", "three", "four", "five", "six"];

/** The most choices a "select up to three" / "Select 1-3" question takes; Infinity when it sets no limit. */
export function choiceLimit(label: string): number {
  const t = label.toLowerCase();
  const said =
    /\b(?:up to|at most|no more than|(?:a )?maximum of|max(?:imum)?)\s+(\d+|one|two|three|four|five|six)\b/.exec(t)?.[1] ??
    /\b(?:select|choose|pick|check)\s+(?:\d+\s*(?:-|\u2013|to|or)\s*)?(\d+|one|two|three|four|five|six)\b/.exec(t)?.[1];
  if (said === undefined) return Number.POSITIVE_INFINITY;
  return COUNT_WORDS.includes(said) ? COUNT_WORDS.indexOf(said) + 1 : Number(said);
}

export function isOfferDeadlineLabel(n: string): boolean {
  return (
    (/\bdeadlines?\b/.test(n) && /\b(offers?|recruiting|interview process)\b/.test(n)) ||
    /^do you have any (deadlines?|time ?lines?)( or (deadlines?|time ?line considerations|time ?lines?|time constraints))?( (that )?we should (be aware of|know about))?$/.test(n)
  );
}

// ---------- offices ----------

const CITY_ALIASES: ReadonlyArray<readonly string[]> = [
  ["new york", "nyc", "new york city"],
  ["san francisco", "sf"],
];
const FOREIGN_RE = /\b(canada|uk|united kingdom|europe|emea|india|ireland|latam|apac|mexico)\b/;
/** Never chosen as a fallback office. */
const NOT_AN_OFFICE_RE = /^(select\b.*|none\b.*|n a|no preference|not applicable|other)$|\b(no|not)\b/;

/** The option for one saved city: equal to it, else starting with it, else holding it as whole words. */
function locationIndex(options: readonly string[], city: string): number | null {
  const name = norm(city.split(",")[0] ?? "");
  if (!name) return null;
  const aliases = CITY_ALIASES.find((g) => g.includes(name)) ?? [name];
  const texts = options.map(norm);
  const tiers = [
    (t: string, a: string) => t === a,
    (t: string, a: string) => t.startsWith(`${a} `),
    holds,
  ];
  for (const fits of tiers) {
    const hits = texts.flatMap((t, i) => (!/\b(no|not)\b/.test(t) && !FOREIGN_RE.test(t) && aliases.some((a) => fits(t, a)) ? [i] : []));
    const us = hits.find((i) => /\b(us|u s|usa|united states)\b/.test(texts[i] ?? ""));
    const best = us ?? hits[0];
    if (best !== undefined) return best;
  }
  return null;
}

/**
 * Distinct options in preference order: saved cities first, then (only when open to any location) the rest in page
 * order. Computed from the options alone, so the 1st/2nd/3rd dropdowns of one form never repeat an office.
 */
export function rankLocationOptions(options: readonly string[], saved: readonly string[], openToAny: boolean): number[] {
  const ranked: number[] = [];
  for (const city of saved) {
    const i = locationIndex(options, city);
    if (i !== null && !ranked.includes(i)) ranked.push(i);
  }
  if (openToAny) {
    options.forEach((o, i) => {
      if (norm(o) !== "" && !NOT_AN_OFFICE_RE.test(norm(o)) && !ranked.includes(i)) ranked.push(i);
    });
  }
  return ranked;
}

const ANY_OFFICE_RE = /^(no (strong )?preference|any|any (office|location)|open to any( (office|location))?|flexible)$/;

/** The first saved city the list offers; else, when open to any, its "No preference" choice. */
function officeIndex(options: readonly string[], saved: readonly string[], openToAny: boolean): number | null {
  const ranked = rankLocationOptions(options, saved, false)[0];
  if (ranked !== undefined) return ranked;
  const any = openToAny ? options.findIndex((o) => ANY_OFFICE_RE.test(norm(o))) : -1;
  return any >= 0 ? any : null;
}

// ---------- engineering interests ----------

const INTEREST_SYNONYMS: ReadonlyArray<readonly string[]> = [
  ["full stack", "fullstack", "product"],
  ["backend", "back end", "server"],
  ["frontend", "front end"],
  ["infrastructure", "infra", "platform"],
  ["machine learning", "ml", "ai"],
  ["mobile", "ios", "android"],
];

/** Options naming this interest: by its own name first, then by a synonym. iOS and Android only widen "Mobile". */
function interestIndexes(options: readonly string[], interest: string): number[] {
  const own = norm(interest);
  if (!own) return [];
  const group = INTEREST_SYNONYMS.find((g) => g.includes(own)) ?? [own];
  const words = own === "ios" || own === "android" ? [own, "mobile"] : group;
  const texts = options.map(norm);
  const named = texts.flatMap((t, i) => (holds(t, own) ? [i] : []));
  const similar = texts.flatMap((t, i) => (!named.includes(i) && words.some((w) => holds(t, w)) ? [i] : []));
  return [...named, ...similar].filter((i) => !/\b(no|not|none)\b/.test(texts[i] ?? ""));
}

/** One distinct option per saved interest, in preference order. */
export function rankInterestOptions(options: readonly string[], saved: readonly string[]): number[] {
  const ranked: number[] = [];
  for (const interest of saved) {
    const i = interestIndexes(options, interest).find((x) => !ranked.includes(x));
    if (i !== undefined) ranked.push(i);
  }
  return ranked;
}

/** Every option matching any saved interest, in page order (multi-checkbox questions). */
export function allInterestOptions(options: readonly string[], saved: readonly string[]): string[] {
  const hits = new Set(saved.flatMap((s) => interestIndexes(options, s)));
  return options.filter((_, i) => hits.has(i));
}

// ---------- start date ----------

interface Span {
  from: number;
  to: number;
}

const DAY_MS = 86_400_000;
const day = (year: number, month: number, date: number): number => Date.UTC(year, month, date) / DAY_MS;
/** Zero-based first and last month of a named period within its year. */
const PERIODS: Record<string, [number, number]> = {
  jan: [0, 0], feb: [1, 1], mar: [2, 2], apr: [3, 3], may: [4, 4], jun: [5, 5], jul: [6, 6], aug: [7, 7], sep: [8, 8], oct: [9, 9], nov: [10, 10], dec: [11, 11],
  spring: [0, 4], summer: [5, 7], fall: [8, 11], autumn: [8, 11],
};
const PERIOD_RE =
  /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec|spring|summer|fall|autumn)\b\.?(?:\s+(?:of\s+)?(20\d{2}))?|\b(20\d{2})\b/g;
const UNIT_DAYS: Record<string, number> = { day: 1, week: 7, month: 31 };

/** "Within 2 weeks", "1-3 months", "3+ months", "Immediately": days from today. Null when not a relative wording. */
function relativeSpan(t: string): Span | null {
  if (/^(immediately|immediate|asap|as soon as possible|right away|now)\b/.test(t)) return { from: 0, to: 7 };
  const range = /(\d+)\s*(day|week|month)?s?\s*(?:-|to)\s*(\d+)\s*(day|week|month)s?/.exec(t);
  if (range) {
    const high = UNIT_DAYS[range[4] ?? ""] ?? 0;
    const low = UNIT_DAYS[range[2] ?? ""] ?? high;
    return { from: Number(range[1]) * low, to: Number(range[3]) * high };
  }
  const one = /(\d+)\s*(\+)?\s*(day|week|month)s?/.exec(t);
  if (!one) return null;
  const days = Number(one[1]) * (UNIT_DAYS[one[3] ?? ""] ?? 0);
  if (one[2] || /\b(more than|over|at least|or more|or longer)\b/.test(t)) return { from: days, to: Number.POSITIVE_INFINITY };
  return /\b(within|less than|under|up to)\b/.test(t) ? { from: 0, to: days } : null;
}

/** "January 2027", "Spring 2027", "June 2027 or later", "After graduation (Dec 2026)": epoch days. */
function calendarSpan(t: string, graduation: string | undefined): Span | null {
  const found = [...t.matchAll(PERIOD_RE)].map((m) => ({
    name: m[1] === undefined ? undefined : (PERIODS[m[1]] ? m[1] : m[1].slice(0, 3)),
    year: m[2] ?? m[3],
  }));
  const spans: Span[] = [];
  let year: number | undefined;
  // Backwards, so "Jan - Mar 2027" lends its year to "Jan".
  for (const p of found.reverse()) {
    year = p.year ? Number(p.year) : year;
    if (year === undefined) return null;
    const months = p.name === undefined ? [0, 11] : PERIODS[p.name];
    if (!months) return null;
    spans.unshift({ from: day(year, months[0] ?? 0, 1), to: day(year, (months[1] ?? 0) + 1, 0) });
  }
  const first = spans[0];
  const last = spans.at(-1);
  if (/\b(after|upon|following) graduat/.test(t)) {
    const g = /^(\d{4})-(\d{2})/.exec(graduation ?? "");
    const from = first?.from ?? (g ? day(Number(g[1]), Number(g[2]) - 1, 1) : undefined);
    return from === undefined ? null : { from, to: Number.POSITIVE_INFINITY };
  }
  if (!first || !last || spans.length > 2) return null;
  if (/\bafter\b/.test(t)) return { from: last.to + 1, to: Number.POSITIVE_INFINITY };
  if (/\b(or later|onwards?|and beyond|or after)\b|\+/.test(t)) return { from: first.from, to: Number.POSITIVE_INFINITY };
  if (/\bbefore\b/.test(t)) return { from: Number.NEGATIVE_INFINITY, to: first.from - 1 };
  if (/\b(or earlier|or sooner)\b|^by\b/.test(t)) return { from: Number.NEGATIVE_INFINITY, to: last.to };
  return { from: first.from, to: last.to };
}

/**
 * The option holding a graduation month ("December 2026"): that month written out, else the one range the whole month
 * lies in ("September to December 2026", "Fall 2026"). A date in brackets explains the words before it. "Winter 2026"
 * may be either end of the year and is never read.
 */
export function graduationIndex(options: readonly string[], value: string): number | null {
  const at = Date.parse(`1 ${value} UTC`);
  if (Number.isNaN(at)) return null;
  const when = new Date(at);
  const month: Span = { from: day(when.getUTCFullYear(), when.getUTCMonth(), 1), to: day(when.getUTCFullYear(), when.getUTCMonth() + 1, 0) };
  const hits = options.flatMap((o, i) => {
    const t = o.toLowerCase().replace(/[\u2013\u2014]/g, "-").replace(/\bprior to\b/g, "before").trim();
    const named = /\(([^)]*\b20\d{2}\b[^)]*)\)/.exec(t)?.[1];
    const read = named && !/\b(before|after)\b/.test(t) ? named : t;
    if (/\bwinter\b/.test(read)) return [];
    const span = calendarSpan(read, undefined);
    return span && span.from <= month.from && month.to <= span.to ? [{ i, ...span }] : [];
  });
  const inner = hits.filter((a) => hits.every((b) => a.from >= b.from && a.to <= b.to));
  if (inner.length === 1) return inner[0]?.i ?? null;
  // The list says what to pick when it does not hold the date: only when every other choice was read, and none fits.
  const unlisted = options.flatMap((o, i) => (/\b(?:not listed|none of (?:the above|these))\b/i.test(o) ? [i] : []));
  const readable = options.every((o, i) => unlisted.includes(i) || calendarSpan(o.toLowerCase().replace(/[\u2013\u2014]/g, "-").trim(), undefined) !== null);
  return hits.length === 0 && unlisted.length === 1 && readable ? unlisted[0]! : null;
}

/**
 * The option whose text or date range contains the start date. When several do, only one that lies inside all the others
 * wins ("January 2027" over "After graduation"); otherwise null.
 */
function startDateIndex(options: readonly string[], spec: Extract<PickSpec, { kind: "startDate" }>): number | null {
  const epoch = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;
  const today = epoch(spec.today);
  const start = Math.max(epoch(spec.start), today);
  const hits = options.flatMap((o, i) => {
    const t = o.toLowerCase().replace(/[\u2013\u2014]/g, "-").trim();
    const relative = relativeSpan(t);
    const span = relative ? { from: today + relative.from, to: today + relative.to } : calendarSpan(t, spec.graduation);
    return span && start >= span.from && start <= span.to ? [{ i, ...span }] : [];
  });
  const inner = hits.filter((a) => hits.every((b) => a.from >= b.from && a.to <= b.to));
  return inner.length === 1 ? (inner[0]?.i ?? null) : null;
}

/** The share of time an option names: a range, a ceiling or a single figure. Null when it names none. */
function travelRange(option: string): { low: number; high: number } | null {
  const t = option.toLowerCase();
  if (!/%|percent/.test(t) || /\b(more than|over|above|at least|greater)\b|\+/.test(t)) return /%|percent/.test(t) ? { low: 101, high: 101 } : null;
  const range = /(\d{1,3})\s*(?:%|percent)?\s*(?:-|\u2013|\u2014|to)\s*(\d{1,3})\s*(?:%|percent)/.exec(t);
  if (range) return { low: Number(range[1]), high: Number(range[2]) };
  const one = /(\d{1,3})\s*(?:%|percent)/.exec(t);
  if (!one) return { low: 101, high: 101 };
  const n = Number(one[1]);
  // "Up to 25%" agrees to 25: only someone who saved that much or more may pick it.
  return /\b(less than|under|below)\b/.test(t) ? { low: 0, high: n - 1 } : { low: n, high: n };
}

function travelIndex(options: readonly string[], spec: Extract<PickSpec, { kind: "travel" }>): number | null {
  // A list of bare figures under a question about a percentage ("0-25", "26-50") reads as percentages.
  const bare = !options.some((o) => /%|percent/i.test(o)) && options.every((o) => /^\s*(up to )?\d{1,3}(\s*(-|\u2013|to)\s*\d{1,3})?\s*$|^\s*(none|select.*|n\/?a)\s*$/i.test(o));
  const ranges = options.map((o) => travelRange(bare ? o.replace(/\d{1,3}/g, "$&%") : o));
  if (ranges.every((r) => r === null)) {
    if (spec.yes === undefined) return null;
    const word = spec.yes ? /^\s*yes\b/i : /^\s*no\b/i;
    const hits = options.flatMap((o, i) => (word.test(o) ? [i] : []));
    return hits.length === 1 ? (hits[0] ?? null) : null;
  }
  const fits = ranges.flatMap((r, i) => (r && r.low <= spec.percent && r.low <= 100 && (spec.percent <= r.high || r.low === r.high) && !/^\s*no\b/i.test(options[i] ?? "") ? [{ i, ...r }] : []));
  // Never more than the user saved: the highest option whose top is within it, and only when it is the only one.
  const within = fits.filter((r) => r.high <= spec.percent);
  const top = Math.max(...within.map((r) => r.high));
  const best = within.filter((r) => r.high === top);
  const exact = best.filter((r) => r.low === r.high);
  const chosen = exact.length > 0 ? exact : best;
  return chosen.length === 1 ? (chosen[0]?.i ?? null) : null;
}

/** Bounds of a yearly pay option in whole units; null when it is not clearly one. */
function payBounds(option: string): { low: number; high: number } | null {
  const t = option.toLowerCase().replace(/,(?=\d{3})/g, "");
  if (/[\u20ac\u00a3\u20b9\u00a5]|\b(eur|gbp|cad|inr|hour|hr|hourly)\b/.test(t)) return null;
  const amounts = [...t.matchAll(/(\d+(?:\.\d+)?)\s*(k)?/g)].map((m) => Number(m[1]) * (m[2] ? 1000 : 1));
  if (amounts.length === 0 || amounts.length > 2 || amounts.some((a) => a < 1000)) return null;
  const [first = 0, second] = amounts;
  if (second !== undefined) return { low: first, high: second };
  if (/\b(less than|under|below|up to)\b/.test(t)) return { low: 0, high: first - 1 };
  if (/\+|\b(or (more|above|higher)|and (above|up)|over|above|more than|at least)\b/.test(t)) return { low: first, high: Number.MAX_SAFE_INTEGER };
  return null;
}

/** The index of the option that answers, or null (the human chooses). */
export function pickSavedAnswer(spec: PickSpec, options: readonly string[]): number | null {
  if (spec.kind === "startDate") return startDateIndex(options, spec);
  if (spec.kind === "rating") return ratingIndex(options, spec.level);
  if (spec.kind === "travel") return travelIndex(options, spec);
  if (spec.kind === "yearlyPay") {
    const hits = options.flatMap((o, i) => (/^(salary|salaried|annual(ly)?|yearly|per (year|annum))( salary| pay)?$/i.test(o.trim()) ? [i] : []));
    return hits.length === 1 ? (hits[0] ?? null) : null;
  }
  if (spec.kind === "payRange") {
    const hits = options.flatMap((o, i) => {
      const b = payBounds(o);
      return b && b.low <= spec.amount && spec.amount <= b.high ? [i] : [];
    });
    return hits.length === 1 ? (hits[0] ?? null) : null;
  }
  if (spec.kind === "office") return officeIndex(options, spec.saved, spec.openToAny);
  const ranked = spec.kind === "location" ? rankLocationOptions(options, spec.saved, spec.openToAny) : rankInterestOptions(options, spec.saved);
  return ranked[spec.ordinal - 1] ?? null;
}
