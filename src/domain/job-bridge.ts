/**
 * LinkedIn/Indeed bridge: the pure parts. We never open those pages, so everything known about the job comes from the
 * link's own words (or the share text) and what the user types. Safe to import from client components.
 */
import { isBlockedSite } from "./job-posting";
import { classifyLocation } from "./job-location";
import { hasWord } from "./job-text";

export type BridgeSite = "LinkedIn" | "Indeed";

export interface BridgeHints {
  readonly title: string;
  readonly company: string;
}

const NO_HINTS: BridgeHints = { title: "", company: "" };

function toUrl(input: string): URL | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

export function detectBridgeSite(input: string): BridgeSite | null {
  const url = toUrl(input);
  if (!url || !isBlockedSite(url.hostname)) return null;
  return url.hostname.split(".").includes("indeed") ? "Indeed" : "LinkedIn";
}

function fromSlug(slug: string): string {
  let text = slug;
  try {
    text = decodeURIComponent(slug);
  } catch {
    // keep the raw slug
  }
  return text.split(/[-_+\s]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ").slice(0, 200);
}

/** Title and company from the words in the link, when there are any. */
export function parseBridgeLink(input: string): BridgeHints {
  if (!detectBridgeSite(input)) return NO_HINTS;
  const url = toUrl(input)!;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] === "jobs" && parts[1] === "view" && parts[2]) {
    const slug = parts[2].replace(/-?\d+$/, "");
    const at = slug.lastIndexOf("-at-");
    return at > 0 ? { title: fromSlug(slug.slice(0, at)), company: fromSlug(slug.slice(at + 4)) } : { title: fromSlug(slug), company: "" };
  }
  // indeed.com/cmp/<company>/jobs/<title>-<hex id>
  if ((parts[0] === "cmp" || parts[0] === "company") && parts[1]) {
    const title = parts[2] === "jobs" && parts[3] ? fromSlug(parts[3].replace(/-[0-9a-f]{8,}$/i, "")) : "";
    return { title, company: fromSlug(parts[1]) };
  }
  return NO_HINTS;
}

export function extractFirstUrl(text: string): string | null {
  const m = /https?:\/\/[^\s<>"']+/i.exec(text);
  return m ? m[0].replace(/[.,;:!?)\]}]+$/, "") : null;
}

/** Common share/page titles. A guess the user can edit. */
function parseShareText(text: string): BridgeHints {
  const t = text.replace(/https?:\/\/\S+/gi, " ").replace(/\s+/g, " ").trim().slice(0, 400);
  const hiring = /^(.{1,100}?) hiring (.{1,150}?)(?: in [^|]{1,100})?(?: \| LinkedIn)?$/i.exec(t);
  if (hiring) return { company: hiring[1]!.trim(), title: hiring[2]!.trim() };
  const checkOut = /job at (.{1,100}?): (.{1,150})$/i.exec(t);
  if (checkOut) return { company: checkOut[1]!.trim(), title: checkOut[2]!.trim() };
  const indeed = /^(.{1,150}?) - (.{1,100}?) - .{1,100}? - Indeed(?:\.com)?$/i.exec(t);
  if (indeed) return { title: indeed[1]!.trim(), company: indeed[2]!.trim() };
  return NO_HINTS;
}

export interface SharedInput {
  readonly url?: string;
  readonly text?: string;
  readonly title?: string;
}

export interface SharedLink extends BridgeHints {
  readonly url: string;
}

/** What the phone's share sheet sent: apps put the link in `url`, or (Android, often) inside `text`. */
export function parseShare(input: SharedInput): SharedLink {
  const url = [input.url, input.text, input.title].map((s) => extractFirstUrl((s ?? "").slice(0, 4000))).find((u) => u !== null) ?? "";
  const link = parseBridgeLink(url);
  const hints = detectBridgeSite(url) ? [parseShareText(input.title ?? ""), parseShareText(input.text ?? "")] : [];
  const pick = (key: keyof BridgeHints) => link[key] || hints.find((h) => h[key])?.[key] || "";
  return { url, title: pick("title"), company: pick("company") };
}

/* ------------------------------ company names ----------------------------- */

const LEGAL_SUFFIX = new Set([
  "inc", "incorporated", "llc", "llp", "ltd", "limited", "corp", "corporation", "co", "company", "technologies", "technology", "holdings", "group", "plc", "gmbh",
]);

function companyWords(name: string): string[] {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'’.]/g, "") // "L.L.C." -> "llc"
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function withoutSuffix(words: string[]): string[] {
  const out = [...words];
  while (out.length > 1 && LEGAL_SUFFIX.has(out[out.length - 1]!)) out.pop();
  if (out.length > 1 && out[out.length - 1] === "and") out.pop();
  return out;
}

/** Comparison key: "Acme Technologies, Inc." and "acme" are the same company. */
export function companyKey(name: string): string {
  return withoutSuffix(companyWords(name)).join("");
}

/** A board's published name belongs to this company: one comparison key starts the other. */
export function namesFit(published: string, company: string): boolean {
  const a = companyKey(published);
  const b = companyKey(company);
  return a !== "" && b !== "" && (a.startsWith(b) || b.startsWith(a));
}

export const MAX_TOKEN_VARIANTS = 3;

/** Likely board tokens, most likely first. Few on purpose: each one is tried on three job boards. */
export function boardTokenVariants(company: string): string[] {
  const all = companyWords(company);
  const short = withoutSuffix(all);
  const joined = short.join("");
  if (!joined) return [];
  const variants = [joined, short.join("-"), all.join(""), all.join("-"), `${joined}hq`];
  return [...new Set(variants)].filter((v) => v.length <= 64).slice(0, MAX_TOKEN_VARIANTS);
}

/* ------------------------------ title matching ---------------------------- */

const SENIORITY = new Set(["senior", "staff", "principal", "lead", "manager", "director", "head", "vp", "intern"]);
const EARLY = new Set(["newgrad", "junior", "associate"]);
const NOISE = new Set(["remote", "hybrid", "onsite", "the", "a", "an", "of", "and", "for"]);
const LEVELS: Readonly<Record<string, number>> = { i: 1, ii: 2, iii: 3, iv: 4, "1": 1, "2": 2, "3": 3, "4": 4 };

interface ParsedTitle {
  readonly key: string;
  readonly core: ReadonlySet<string>;
  readonly seniority: string;
  readonly level: number | null;
  readonly early: boolean;
  readonly years: readonly string[];
}

function parseTitle(title: string): ParsedTitle {
  const text = title
    .toLowerCase()
    .replace(/\b(new[\s-]*grad(uate)?s?|university[\s-]*grad(uate)?s?|college[\s-]*grad(uate)?s?|recent[\s-]*grad(uate)?s?|early[\s-]*(in[\s-]*)?careers?|entry[\s-]*level)\b/g, " newgrad ")
    .replace(/\bfront[\s-]+end\b/g, "frontend")
    .replace(/\bback[\s-]+end\b/g, "backend")
    .replace(/\bfull[\s-]+stack\b/g, "fullstack")
    .replace(/\bon[\s-]+site\b/g, "onsite")
    .replace(/\b(swe|sde)\b/g, "software engineer")
    .replace(/\b(sr|snr)\b/g, "senior")
    .replace(/\bjr\b/g, "junior")
    .replace(/\beng\b/g, "engineer")
    .replace(/\bdev\b/g, "developer")
    .replace(/\binternship\b/g, "intern");
  const core = new Set<string>();
  const seniority = new Set<string>();
  const years: string[] = [];
  const words: string[] = [];
  let level: number | null = null;
  let early = false;
  for (const w of text.split(/[^a-z0-9+#]+/).filter(Boolean)) {
    if (/^20\d\d$/.test(w)) {
      years.push(w);
      continue;
    }
    if (NOISE.has(w)) continue;
    words.push(w);
    if (w in LEVELS) level = LEVELS[w]!;
    else if (SENIORITY.has(w)) seniority.add(w);
    else if (EARLY.has(w)) early = true;
    else core.add(w);
  }
  return { key: words.join(" "), core, seniority: [...seniority].sort().join(","), level, early, years };
}

/** 3 = same title, 2 = every wanted word is there, 1 = at least 80% of them, 0 = not this job. */
export type TitleRank = 0 | 1 | 2 | 3;

export function titleRank(wanted: string, posted: string): TitleRank {
  const w = parseTitle(wanted);
  const p = parseTitle(posted);
  if (w.core.size === 0 && !w.seniority) return 0;
  if (w.seniority !== p.seniority) return 0;
  // No level means the entry one: "Engineer" may be "Engineer I", never "Engineer II".
  if ((w.level ?? 1) !== (p.level ?? 1)) return 0;
  if (w.years.length > 0 && p.years.length > 0 && !w.years.some((y) => p.years.includes(y))) return 0;
  if (w.key === p.key) return 3;
  if (w.core.size === 0) return 0;
  const shared = [...w.core].filter((t) => p.core.has(t)).length;
  if (shared === w.core.size) return 2;
  return shared / w.core.size >= 0.8 ? 1 : 0;
}

/* -------------------------------- matching -------------------------------- */

export interface BridgeQuery {
  readonly company: string;
  readonly title: string;
  readonly location: string;
}

export interface BridgePosting {
  readonly title: string;
  readonly location: string;
  readonly url: string;
}

/** 2 = the city, 1 = the state (or remote when asked for), 0 = unknown or elsewhere. */
function locationRank(wanted: string, posted: string): number {
  if (!wanted.trim()) return 0;
  if (hasWord(wanted, "remote")) return hasWord(posted, "remote") ? 1 : 0;
  const [city = "", region = ""] = wanted.split(",").map((s) => s.trim());
  const state = /^[a-z]{2}$/i.test(region) ? region.toUpperCase() : "";
  const { tier } = classifyLocation({ text: posted }, { cities: city ? [city] : [], states: state ? [state] : [] });
  if (tier === "PREFERRED_CITY" || (city && hasWord(posted, city))) return 2;
  return tier === "PREFERRED_STATE" || (region && hasWord(posted, region)) ? 1 : 0;
}

export const MAX_BRIDGE_MATCHES = 8;

/**
 * Best matches first. A single result means "this is the one": either only one posting matched, or one is clearly
 * ahead (at least an all-words match and no other with the same title rank and location fit).
 */
export function matchPostings<T extends BridgePosting>(query: BridgeQuery, postings: readonly T[]): T[] {
  const early = parseTitle(query.title).early;
  const scored = postings
    .map((posting) => {
      const rank = titleRank(query.title, posting.title);
      const score = rank * 100 + locationRank(query.location, posting.location) * 10 + (parseTitle(posting.title).early === early ? 1 : 0);
      return { posting, rank, score };
    })
    .filter((s) => s.rank > 0)
    .sort((a, b) => b.score - a.score);
  const [first, second] = scored;
  if (!first) return [];
  const clear = !second || (first.rank >= 2 && first.score > second.score);
  return (clear ? [first] : scored.slice(0, MAX_BRIDGE_MATCHES)).map((s) => s.posting);
}
