/** "Search anything": the pure half of the Cmd+K box. */
export const SEARCH_MIN = 2;
const SEARCH_MAX = 100;

/** What is looked up in the user's rows, or null when there is too little to go on. */
export function searchTerm(q: string | null | undefined): string | null {
  const t = (q ?? "").trim().slice(0, SEARCH_MAX);
  return t.length >= SEARCH_MIN ? t : null;
}

/** A contains-pattern for ILIKE with the user's own %, _ and \ taken literally. */
export const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

export function wordsMatch(text: string, q: string): boolean {
  const hay = text.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

export const moveActive = (at: number, delta: 1 | -1, length: number): number => (length === 0 ? 0 : (at + delta + length) % length);

export interface SearchHit {
  href: string;
  title: string;
  detail: string;
  group: "Pages" | "Applications" | "Jobs";
}
