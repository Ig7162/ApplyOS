/** Technologies a role's or project's own bullets name, offered to the user to confirm. Pure; nothing is saved here. */

import { containsWord, findTerm, normalizeText, TERMS } from "./resume-terms";

/** Vocabulary entries that describe a practice, not a technology. */
const PRACTICES = new Set([
  "relational databases", "NoSQL", "CI/CD", "REST APIs", "cloud", "containerization", "version control", "test automation",
  "end-to-end testing", "unit testing", "microservices", "machine learning", "Agile", "object-oriented programming",
  "distributed systems",
]);

const capitalised = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1);
/** Stricter than the support checks: the capitalisation must be the technology's own ("Lambda", not "a lambda"). */
const named = (text: string, word: string): boolean => containsWord(text, word, true) || containsWord(text, capitalised(word), true);

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Spelled as the bullet spells them ("LWC" stays "LWC"), in the order first named, without the ones already listed. */
export function suggestTechnologies(bullets: readonly string[], existing: readonly string[] = []): string[] {
  let text = normalizeText(bullets.join("\n"));
  const has = new Set(existing.map((e) => (findTerm(e)?.name ?? e.trim()).toLowerCase()));
  const spellings = TERMS.filter((t) => !PRACTICES.has(t.name))
    .flatMap((t) => [t.name, ...(t.aliases ?? [])].map((word) => ({ term: t.name, word })))
    // Longest first, so "GitHub Actions" is taken before "GitHub" can match inside it.
    .sort((a, b) => b.word.length - a.word.length);
  const found = new Map<string, { word: string; index: number }>();
  const original = text;
  for (const { term, word } of spellings) {
    if (!named(text, word)) continue;
    if (!found.has(term)) found.set(term, { word, index: original.toLowerCase().indexOf(word.toLowerCase()) });
    // Single letters and Go are matched by context, so only longer spellings are blanked out.
    if (word.length > 2) text = text.replace(new RegExp(`(?<![A-Za-z0-9+#])${escapeRe(word)}(?![A-Za-z0-9+#])`, "gi"), " | ");
  }
  return [...found]
    .filter(([term]) => !has.has(term.toLowerCase()))
    .sort((a, b) => a[1].index - b[1].index)
    .map(([, v]) => v.word);
}
