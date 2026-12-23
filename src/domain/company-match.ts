/**
 * Pure company-name matching and contact ranking for the warm-intro engine. No I/O.
 */

/** Trailing words that do not tell two companies apart. */
const SUFFIXES = new Set([
  "inc", "incorporated", "llc", "llp", "lp", "ltd", "limited", "corp", "corporation", "co", "company", "plc", "gmbh",
  "technologies", "technology", "labs", "lab",
]);

/** Keys (already normalized) that mean the same employer. */
const ALIASES: Readonly<Record<string, string>> = {
  facebook: "meta",
  metaplatforms: "meta",
  alphabet: "google",
  googledeepmind: "google",
  aws: "amazon",
  amazonwebservices: "amazon",
  square: "block",
  twitter: "x",
  jpmorganchase: "jpmorgan",
};

/** The key two spellings of one company share ("The Meta Platforms, Inc." and "Facebook"). "" for a blank name. */
export function companyKey(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\.com\b/g, "")
    .replace(/[.'’]/g, "")
    .replace(/&|\+/g, " and ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (words.length > 1 && words[0] === "the") words.shift();
  while (words.length > 1 && (SUFFIXES.has(words.at(-1)!) || words.at(-1) === "and")) words.pop();
  // Joined, so "Open AI" / "OpenAI" and a board slug like "warby-parker" agree.
  const key = words.join("");
  return ALIASES[key] ?? key;
}

export const RELATIONSHIPS = ["coworker", "classmate", "alumni", "friend", "recruiter", "other"] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];

const RELATIONSHIP_RANK: Readonly<Record<Relationship, number>> = {
  coworker: 5,
  classmate: 4,
  alumni: 3,
  friend: 2,
  recruiter: 1,
  other: 0,
};

/** 2 = can refer or hire software engineers, 1 = technical, 0 = other. */
export function titleRelevance(title: string): number {
  const t = title.toLowerCase();
  if (/\b(software|backend|back[- ]end|frontend|front[- ]end|full[- ]?stack|platform|mobile|web)\b.*\b(engineer|developer)|\bswe\b|\bsde\b|\bengineering (manager|lead|director)\b|\b(manager|director|head|vp)\b.*\bengineering\b|\brecruit(er|ing|ment)\b|\btalent\b/.test(t)) return 2;
  return /\b(engineer(ing)?|developer|architect|programmer|data|technical)\b/.test(t) ? 1 : 0;
}

export interface RankableContact {
  relationship: Relationship;
  uncwAlum: boolean;
  title: string;
  /** YYYY-MM-DD, or null when unknown. */
  connectedOn: string | null;
}

const closeness = (c: RankableContact): number =>
  Math.max(RELATIONSHIP_RANK[c.relationship], c.uncwAlum ? RELATIONSHIP_RANK.alumni : 0);

/** Best person to ask first: how well they know you, then how relevant their job is, then how recent. */
export function rankContacts<T extends RankableContact>(contacts: readonly T[]): T[] {
  return [...contacts].sort(
    (a, b) =>
      closeness(b) - closeness(a) ||
      titleRelevance(b.title) - titleRelevance(a.title) ||
      (b.connectedOn ?? "").localeCompare(a.connectedOn ?? ""),
  );
}
