/**
 * "One deck of questions": every open question of every waiting, prepared and read-ahead application, each asked once.
 * Pure. What may be answered is what the existing rules allow (inline-fix.ts, ask-flow.ts consent ticks, profile-save.ts
 * facts); when one answer may travel is handoff-groups.ts. Nothing here reaches a model, and no EEO question is ever in
 * the deck.
 */
import { isTitleLabel } from "./field-help";
import { blockedHere, consentTick, type AskLink } from "./ask-flow";
import { companyKey } from "./company-match";
import { ASK_NOTE, findCorrection, type Correction } from "./corrections";
import { UNKNOWN_ABOUT_YOU, DEMOGRAPHIC_RE, reportEntry, type FillReportEntry } from "./fill-report";
import { isFollowUpLabel } from "./follow-up";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";
import { dependsOnForm, kindFamily, sharedInput } from "./handoff-groups";
import { answerFix, checkFixValues, type InlineFix } from "./inline-fix";
import { hasPersonalData, isOneTimeCodeLabel } from "./label-safety";
import { askKey, isLearnableQuestion } from "./learned-answers";
import { namedKey, namedTitle, RATING_MAX, type NamedQuestion } from "./named-questions";
import { matchEquivalent, polarity } from "./option-equivalence";
import { answerIfSaved, COMBINED_RE, currentValue, saveTargetFor, type SaveSources } from "./profile-save";
import { catalogEntry, catalogIdFor, parseSetupAnswer, type CatalogEntry } from "./setup-catalog";
import { classifySetupQuestion, namedValue, withNamed } from "./setup-questions";
import { namesCompany, type QuestionStatus, type XrayQuestion } from "./xray";

export const REJECTED_NOTE = "The site didn't accept your earlier answer.";
export const DECK_COMPANIES = 3;

export type DeckMode = "waiting" | "prepared" | "queued";

/** A profile or /setup fact the profile does not hold yet, asked in the user's own terms. */
export interface DeckFact {
  id: string;
  title: string;
  input: InlineFix["input"];
  options: string[];
  help?: string | undefined;
  target:
    | { store: "setup"; id: string; posted: Record<string, string> }
    /** One row of the lists on /setup (named-questions.ts). */
    | { store: "named"; question: NamedQuestion }
    | { store: "gpa"; education: number }
    | { store: "eduDate"; education: number; which: "startDate" | "endDate" }
    | { store: "postalCode" };
}

export interface DeckItem {
  /** The key every action takes. */
  label: string;
  /** The question in full. */
  text: string;
  kind: string;
  type: "answer" | "consent" | "form";
  /** What this very form takes here; null = only on the form (or through the fact). */
  fix: InlineFix | null;
  fact?: DeckFact | undefined;
  /** The report entry (waiting and prepared). */
  entry?: FillReportEntry | undefined;
  /** Never merged with another application's. */
  perJob: boolean;
  /** The wording names the employer, so it is only shared within that employer. */
  ofCompany?: boolean | undefined;
  note?: string | undefined;
  /** The site did not take the user's answer: asked again, on its own. */
  again?: boolean | undefined;
  why?: string | undefined;
  link?: AskLink | undefined;
}

export interface DeckApp {
  applicationId: string;
  company: string;
  role: string;
  jobUrl: string;
  mode: DeckMode;
  since: Date;
  urgency: number | null;
  fit: number | null;
  items: DeckItem[];
  /** It cannot finish by itself, whatever is answered here. */
  stuck: boolean;
  /** Why it needs the user on the site (sign-in, CAPTCHA, notice, something not shown here). */
  wall: string | null;
}

export interface DeckMember {
  applicationId: string;
  company: string;
  role: string;
  mode: DeckMode;
  item: DeckItem;
}

export interface DeckCard {
  /** Stable while the question stays the same. Holds wording: hashed before it leaves the server. */
  key: string;
  type: "fact" | "answer" | "consent" | "form";
  title: string;
  input: InlineFix["input"];
  options: string[];
  /** The forms' choices differ and share none: each takes the answer only if it has a matching one. */
  mixed: boolean;
  wordings: string[];
  /** The first form's description under the question; a fact's own. */
  help?: string | undefined;
  fact?: DeckFact | undefined;
  note?: string | undefined;
  why?: string | undefined;
  link?: AskLink | undefined;
  members: DeckMember[];
  /** `job`: the answer belongs to one application. `later`: kept for the next forms too. `these`: these forms only. */
  scope: "job" | "later" | "these";
  /** Jobs for which this is the last open question. */
  finishes: number;
  /** The company of each job it appears in, one per job, the `finishes` finishing ones first. */
  companies: string[];
  jobs: number;
}

export interface SiteWall {
  site: string;
  jobs: Array<{ applicationId: string; company: string; role: string; mode: DeckMode; why: string }>;
}

export interface Deck {
  cards: DeckCard[];
  walls: SiteWall[];
  /** Cards that can be answered here. */
  questions: number;
  /** Jobs that finish by themselves once every card is answered. */
  finishable: number;
  /** Jobs with a card that can be answered here. */
  waitingJobs: number;
}

// ---------- facts ----------

const FACT_TITLES: Record<string, string> = { gpa: "Your GPA", postalCode: "Your ZIP code" };

const YES_NO: ReadonlyArray<{ value: string; label: string }> = [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }];

const choiceValue = (item: CatalogEntry, posted: string): unknown => {
  const parsed = parseSetupAnswer(item, [posted]);
  return parsed.ok ? parsed.value : undefined;
};

/** A question that names a skill, an industry or a month: one fact per name, only where any answer to it answers this form. */
function namedFact(entry: FillReportEntry, s: SaveSources): DeckFact | null {
  const question = classifySetupQuestion(entry.label);
  if (question?.id !== "ratings" && question?.id !== "industries" && question?.id !== "startMonths") return null;
  if (namedValue(question, s.facts) !== null) return null;
  const values = question.id === "ratings" ? Array.from({ length: RATING_MAX }, (_, i) => String(i + 1)) : ["yes", "no"];
  if (!values.every((v) => answerIfSaved(entry, { ...s, facts: withNamed(question, v, s.facts)! }) !== null)) return null;
  return {
    id: `named:${namedKey(question)}`, title: namedTitle(question), input: "select",
    options: question.id === "ratings" ? values : YES_NO.map((o) => o.label), target: { store: "named", question },
    ...(question.id === "ratings" ? { help: `1 is the lowest, ${RATING_MAX} the highest.` } : {}),
  };
}

/** The fact that would answer this, only while the profile holds nothing there (nothing saved is ever replaced). */
export function factFor(entry: FillReportEntry, all: readonly FillReportEntry[], s: SaveSources): DeckFact | null {
  const named = namedFact(entry, s);
  if (named) return named;
  const target = saveTargetFor(entry, all, s);
  if (!target) return null;
  if (target.store === "gpa" || target.store === "postalCode") {
    if (currentValue(target, s) !== null) return null;
    const id = target.store === "gpa" ? `gpa:${target.education}` : "postalCode";
    return { id, title: FACT_TITLES[target.store]!, input: "text", options: [], target };
  }
  if (target.store === "eduDate") {
    if (currentValue(target, s) !== null) return null;
    const school = s.resume.education[target.education]?.institution ?? "school";
    const title = target.which === "startDate" ? `When did you start at ${school}?` : `When do you finish at ${school}?`;
    return { id: `eduDate:${target.education}:${target.which}`, title, input: "date", options: [], target };
  }
  if (target.store !== "setup") return null;
  // Two sponsorship facts share one target: take the one this wording asks, and never guess a combined one.
  if (target.ids.length > 1 && COMBINED_RE.test(normalizeLabel(entry.label))) return null;
  const id = target.ids.length > 1 ? (catalogIdFor(entry) ?? target.ids[0]!) : target.ids[0]!;
  const item = catalogEntry(id);
  // Getting to one named place is about that job, not about offices in general.
  if (id === "inOfficeOk" && /\bcommut/i.test(entry.label)) return null;
  if (!item || currentValue({ store: "setup", ids: [id] }, s) !== null) return null;
  const base = (input: InlineFix["input"], options: ReadonlyArray<{ value: string; label: string }> = []): DeckFact => ({
    id: `setup:${id}`, title: item.question, ...(item.help ? { help: item.help } : {}), input, options: options.map((o) => o.label),
    target: { store: "setup", id, posted: Object.fromEntries(options.map((o) => [o.label, o.value])) },
  });
  switch (item.input) {
    case "yesno":
    case "onlyYes": {
      // Asked under this fact only where both a yes and a no would answer the form: else it is another question.
      const store = item.store;
      const both = store === "private" || [true, false].every((v) => answerIfSaved(entry, { ...s, [store]: { ...s[store], [id]: v } }) !== null);
      return both ? base("select", YES_NO) : null;
    }
    case "choice": {
      // At least one of them has to answer this form: "Can you commute to Golden?" is no question about work setups.
      const { store } = item;
      const any = store === "private" || (item.options ?? []).some((o) => answerIfSaved(entry, { ...s, [store]: { ...s[store], [id]: choiceValue(item, o.value) } }) !== null);
      return any ? base("select", item.options ?? []) : null;
    }
    case "url":
    case "date":
      return base(item.input);
    case "text":
    case "list":
    case "number":
      return base("text");
    default:
      return null;
  }
}

/** The text to save for this fact, or null when the answer does not fit it. */
export function factPost(fact: DeckFact, value: string): string | null {
  const t = value.trim();
  if (fact.target.store === "named") return fact.options.includes(t) ? t.toLowerCase() : null;
  if (fact.target.store === "setup") {
    if (fact.input === "select") return Object.prototype.hasOwnProperty.call(fact.target.posted, t) ? fact.target.posted[t]! : null;
    return t || null;
  }
  if (fact.target.store === "gpa") return /^\d(\.\d{1,3})?$/.test(t) && Number(t) <= 5 ? t : null;
  if (fact.target.store === "eduDate") return /^\d{4}-\d{2}(-\d{2})?$/.test(t) ? t.slice(0, 7) : null;
  return /^[A-Za-z0-9][A-Za-z0-9 -]{2,11}$/.test(t) ? t : null;
}

// ---------- items ----------

export interface ReportItems {
  items: DeckItem[];
  /** Something required is left that the deck never shows (self-identification, CAPTCHA, password or code). */
  hidden: boolean;
  /** An answer was not accepted by the site. */
  refused: boolean;
}

/** Self-identification, checks and secrets: never cards. */
const notAQuestion = (e: Pick<FillReportEntry, "label" | "kind" | "source">): boolean => {
  const n = normalizeLabel(e.label);
  return (
    e.source === "eeo" || isEeoLabel(e.label) || (DEMOGRAPHIC_RE.test(n) && !/\b(18|eighteen)\b/.test(n)) ||
    e.kind === "password" || isOneTimeCodeLabel(e.label) || /captcha|not a robot|verify you are human/.test(n)
  );
};

/** Simply left open: nothing was tried or said about it, so a saved answer may settle it. */
export const maySettle = (e: FillReportEntry): boolean => e.outcome === "NEEDS_YOU" && (!e.note || e.note === UNKNOWN_ABOUT_YOU) && !e.fix && e.kind !== "file";

export function reportItems(
  entries: readonly FillReportEntry[],
  o: { prepared: boolean; refused?: readonly string[]; corrections?: readonly Correction[]; sources?: SaveSources | null },
): ReportItems {
  const out: ReportItems = { items: [], hidden: false, refused: false };
  for (const e of entries) {
    if (!e.required || (e.outcome !== "NEEDS_YOU" && e.outcome !== "FAILED") || e.fix?.state === "SAVED") continue;
    if (notAQuestion(e)) {
      out.hidden = true;
      continue;
    }
    const refused = (o.refused?.includes(e.label) ?? false) || e.fix?.state === "FAILED";
    out.refused ||= refused;
    const corrected = findCorrection(e, o.corrections ?? [])?.effect === "ASK";
    const consent = consentTick(e, entries) !== null;
    const fix = consent ? null : answerFix(e, entries, o.prepared);
    const fact = !consent && !refused && !corrected && o.sources ? (factFor(e, entries, o.sources) ?? undefined) : undefined;
    const type = consent ? "consent" : fix || fact ? "answer" : "form";
    const blocked = type === "form" ? blockedHere(e) : null;
    out.items.push({
      label: e.label, text: e.wording ?? e.label, kind: e.kind, type, fix, fact, entry: e,
      perJob: consent || refused || corrected || type === "form" || dependsOnForm(e.label, e.kind, fix?.options) || hasPersonalData(e.label) || (e.help !== undefined && isTitleLabel(e.label)),
      ...(refused ? { again: true, note: e.note ?? REJECTED_NOTE } : corrected ? { note: ASK_NOTE } : e.note ? { note: e.note } : {}),
      ...(blocked ? { why: blocked.why, ...(blocked.link ? { link: blocked.link } : {}) } : {}),
    });
  }
  return out;
}

function xrayFix(q: XrayQuestion): InlineFix | null {
  if (q.kind === "file" || q.kind === "checkbox" || q.kind === "unknown") return null;
  const options = q.options.length > 0 ? q.options : q.kind === "yesno" ? ["Yes", "No"] : [];
  if (options.length > 0) return { input: q.kind === "checkboxes" ? "checklist" : "select", options };
  const input = q.kind === "url" || q.kind === "email" || q.kind === "tel" || q.kind === "date" || q.kind === "textarea" ? q.kind : "text";
  return { input, options: [] };
}

/** A read-ahead form's questions that no saved answer covers (domain/xray.ts `questionStatus`). */
export function xrayItems(
  questions: ReadonlyArray<{ question: XrayQuestion; status: QuestionStatus }>,
  sources: SaveSources | null,
): DeckItem[] {
  const out: DeckItem[] = [];
  for (const { question: q, status } of questions) {
    if (status.status !== "ask" && status.status !== "yours") continue;
    if (q.eeo || notAQuestion({ label: q.label, kind: q.kind, source: "none" }) || isFollowUpLabel(q.label)) continue;
    const entry = reportEntry({
      label: q.label, kind: q.kind, required: true, outcome: "NEEDS_YOU", source: "none",
      ...(q.options.length > 0 ? { options: q.options } : {}),
      ...(q.help ? { help: q.help } : {}),
    });
    // A heading whose question is in the description is this form's own question.
    const own = q.help !== undefined && isTitleLabel(q.label);
    const base = { label: q.label, text: q.label, kind: q.kind, entry };
    const fact = sources ? (factFor(entry, [entry], sources) ?? undefined) : undefined;
    if (status.status === "ask") {
      out.push({
        ...base, type: "answer", fix: xrayFix(q), fact,
        ofCompany: status.scope === "company",
        perJob: own || (dependsOnForm(q.label, q.kind, q.options) && status.scope !== "company"),
      });
    } else if (fact) {
      out.push({ ...base, type: "answer", fix: null, fact, perJob: false });
    } else {
      out.push({ ...base, type: "form", fix: null, perJob: true, why: status.reason, ...(status.fix ? { link: { href: status.fix.href, label: status.fix.field } } : {}) });
    }
  }
  return out;
}

// ---------- the deck ----------

function keyOf(app: DeckApp, item: DeckItem): string {
  if (item.type === "consent") return `consent|${app.applicationId}|${item.label}|${item.text}`;
  if (item.type === "form") return `form|${app.applicationId}|${item.label}`;
  if (item.fact) return `fact|${item.fact.id}`;
  const family = `${normalizeLabel(item.label)}|${kindFamily(item.kind)}`;
  // A refused or corrected question is its own card, so it shows up as a new one.
  if (item.perJob) return `job|${app.applicationId}|${family}|${item.again ? "again" : ""}`;
  return item.ofCompany ? `q|${family}|${companyKey(app.company)}` : `q|${family}`;
}

/** The choices a question offers, whatever their order. */
const choicesOf = (item: DeckItem): string => [...(item.fix?.options ?? [])].map(normalizeLabel).sort().join("|");

/**
 * Wordings that differ only in the words around the question ("Please select your preferred team", "Preferred team")
 * and offer the very same choices go on one card: from each such key to the key of the first wording met.
 */
function sameQuestions(apps: readonly DeckApp[]): (app: DeckApp, item: DeckItem) => string {
  const first = new Map<string, string>();
  const keyFor = (app: DeckApp, item: DeckItem): string => {
    const own = keyOf(app, item);
    if (!own.startsWith("q|")) return own;
    const alike = `${askKey(normalizeLabel(item.label))}|${kindFamily(item.kind)}|${item.ofCompany ? companyKey(app.company) : ""}|${choicesOf(item)}`;
    const known = first.get(alike);
    if (known === undefined) first.set(alike, own);
    return known ?? own;
  };
  for (const app of apps) for (const item of app.items) keyFor(app, item);
  return keyFor;
}

/** The values this form would be given for the card's answer, or null when it cannot take it. */
export function memberValues(item: Pick<DeckItem, "fix">, values: readonly string[]): string[] | null {
  const fix = item.fix;
  if (!fix) return null;
  const direct = checkFixValues(fix, values);
  if (direct || (fix.input !== "select" && fix.input !== "checklist")) return direct;
  const matched = values.map((v) => matchEquivalent(fix.options, { values: [v], ...(polarity(v) === null ? {} : { yesNo: polarity(v)! }) }));
  return matched.every((m): m is string => m !== null) ? checkFixValues(fix, matched) : null;
}

function cardInput(members: readonly DeckMember[]): { input: InlineFix["input"]; options: string[]; mixed: boolean } {
  const fixes = members.flatMap((m) => (m.item.fix ? [m.item.fix] : []));
  if (fixes.length === 0) return { input: "text", options: [], mixed: false };
  const shared = sharedInput(fixes);
  if (shared) return { ...shared, mixed: false };
  // No choice every form has: ask with all of them, and give each form the one it understands.
  const options: string[] = [];
  const seen = new Set<string>();
  for (const o of fixes.flatMap((f) => f.options)) {
    if (!seen.has(normalizeLabel(o))) options.push(o);
    seen.add(normalizeLabel(o));
  }
  return { input: fixes[0]!.input, options, mixed: true };
}

/** Whether answering on the card settles this member without the user doing anything else. */
function takes(card: Pick<DeckCard, "type" | "mixed">, m: DeckMember): boolean {
  if (card.type === "form") return false;
  // A saved fact is also picked up by a prepared or queued run's own rules; an open form needs it typed now.
  if (card.type === "fact") return m.mode !== "waiting" || m.item.fix !== null;
  if (card.type === "consent") return true;
  return m.item.fix !== null && !card.mixed;
}

const siteName = (url: string): string => (URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, "") : "Other sites");

export function buildDeck(apps: readonly DeckApp[]): Deck {
  const ordered = [...apps].sort((a, b) => a.since.getTime() - b.since.getTime() || a.applicationId.localeCompare(b.applicationId));
  const found = new Map<string, DeckMember[]>();
  const open = new Map<string, Set<string>>();
  const keyFor = sameQuestions(ordered);
  for (const app of ordered) {
    const keys = new Set<string>();
    open.set(app.applicationId, keys);
    for (const item of app.items) {
      const key = keyFor(app, item);
      keys.add(key);
      const members = found.get(key) ?? [];
      found.set(key, members);
      members.push({ applicationId: app.applicationId, company: app.company, role: app.role, mode: app.mode, item });
    }
  }
  const byId = new Map(apps.map((a) => [a.applicationId, a]));

  const cards = [...found].map(([key, members]) => {
    const first = members[0]!.item;
    const fact = members.find((m) => m.item.fact && key.startsWith("fact|"))?.item.fact;
    const type: DeckCard["type"] = fact ? "fact" : first.type === "consent" ? "consent" : first.type === "form" ? "form" : "answer";
    const input = fact ? { input: fact.input, options: fact.options, mixed: false } : type === "answer" ? cardInput(members) : { input: "text" as const, options: [], mixed: false };
    const wordings = [...new Map(members.map((m) => [normalizeLabel(m.item.text), m.item.text])).values()];
    const ids = [...new Set(members.map((m) => m.applicationId))];
    const card: DeckCard = {
      key, type, title: fact?.title ?? first.text, ...input, wordings, fact, members,
      note: first.note, why: first.why, link: first.link, help: fact ? fact.help : first.entry?.help, finishes: 0,
      scope: fact ? "later" : type !== "answer" || first.perJob ? "job" : members.some((m) => isLearnableQuestion({ label: m.item.label, kind: m.item.kind, options: m.item.fix?.options }) && !namesCompany(m.item.label, m.company)) ? "later" : "these", jobs: ids.length, companies: [],
    };
    const finishing = ids.filter((id) => {
      const app = byId.get(id)!;
      const keys = open.get(id)!;
      return !app.stuck && keys.size === 1 && members.filter((m) => m.applicationId === id).every((m) => takes(card, m));
    });
    card.finishes = finishing.length;
    const rank = [...finishing, ...ids.filter((id) => !finishing.includes(id))];
    card.companies = rank.map((id) => byId.get(id)!.company);
    return card;
  });

  const most = (c: DeckCard, pick: (a: DeckApp) => number | null) => Math.max(-1, ...c.members.map((m) => pick(byId.get(m.applicationId)!) ?? -1));
  const oldest = (c: DeckCard) => Math.min(...c.members.map((m) => byId.get(m.applicationId)!.since.getTime()));
  cards.sort(
    (a, b) =>
      // What can be answered here comes first.
      Number(a.type === "form") - Number(b.type === "form") ||
      // Then what serves many forms, apart from what belongs to one job.
      Number(a.scope === "job") - Number(b.scope === "job") ||
      b.finishes - a.finishes || b.jobs - a.jobs || most(b, (x) => x.urgency) - most(a, (x) => x.urgency) ||
      most(b, (x) => x.fit) - most(a, (x) => x.fit) || oldest(a) - oldest(b) || a.key.localeCompare(b.key),
  );

  const settled = (app: DeckApp) =>
    !app.stuck && app.items.length > 0 &&
    cards.every((c) => c.members.every((m) => m.applicationId !== app.applicationId || takes(c, m)));

  const walls = new Map<string, SiteWall>();
  for (const app of ordered) {
    if (app.wall === null) continue;
    const site = siteName(app.jobUrl);
    const group = walls.get(site) ?? { site, jobs: [] };
    walls.set(site, group);
    group.jobs.push({ applicationId: app.applicationId, company: app.company, role: app.role, mode: app.mode, why: app.wall });
  }

  return {
    cards,
    walls: [...walls.values()],
    questions: cards.filter((c) => c.type !== "form").length,
    finishable: apps.filter(settled).length,
    waitingJobs: new Set(cards.filter((c) => c.type !== "form").flatMap((c) => c.members.map((m) => m.applicationId))).size,
  };
}

/** Where the answer goes, in the user's words. */
export const SCOPE_TEXT: Readonly<Record<DeckCard["scope"], string>> = {
  later: "Asked once. Kept for later forms too.",
  these: "Asked once, for these forms only.",
  job: "For this job only.",
};

export const cardCompanies = (companies: readonly string[]): string =>
  companies.length > DECK_COMPANIES
    ? `${companies.slice(0, DECK_COMPANIES).join(", ")} + ${companies.length - DECK_COMPANIES} more`
    : companies.join(", ");

const jobWord = (n: number): string => `${n} ${n === 1 ? "job" : "jobs"}`;

/** "Acme (2 jobs), Initech": a company with several jobs is named once, with its count. */
const named = (companies: readonly string[]): string => {
  const count = new Map<string, number>();
  for (const c of companies) count.set(c, (count.get(c) ?? 0) + 1);
  return cardCompanies([...count].map(([name, n]) => (n > 1 ? `${name} (${jobWord(n)})` : name)));
};

/** What the card finishes and which jobs those are; apart from them, the other jobs that ask it. */
export function cardReach(c: Pick<DeckCard, "finishes" | "jobs" | "companies">): { reach: string; also?: string } {
  if (c.finishes === 0) return { reach: `In ${jobWord(c.jobs)}: ${named(c.companies)}` };
  const reach = `Finishes ${jobWord(c.finishes)}: ${named(c.companies.slice(0, c.finishes))}`;
  const others = c.companies.slice(c.finishes);
  if (others.length === 0) return { reach };
  return { reach, also: `${others.length} other ${others.length === 1 ? "job also asks" : "jobs also ask"} it: ${named(others)}` };
}

export const deckBannerText = (d: Pick<Deck, "questions" | "finishable" | "waitingJobs">): string => {
  const q = d.questions === 1 ? "1 question" : `${d.questions} questions`;
  if (d.finishable > 0) return `${q} would finish ${d.finishable === 1 ? "1 job" : `${d.finishable} jobs`}`;
  return `${q} waiting in ${d.waitingJobs === 1 ? "1 job" : `${d.waitingJobs} jobs`}`;
};
