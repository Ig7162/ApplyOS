/**
 * The posting's keywords as the review screen shows them. Pure. A keyword may only be put into a bullet when that job's
 * or project's own data supports it: a technology used at one job is never claimed for another.
 */
import { sourceText, type SourceEntry, type SourceResume } from "./resume-facts";
import type { LintReport } from "./resume-lint";
import type { TailoredResume } from "./resume-tailor";
import { containsWord, findTerm, isSupported } from "./resume-terms";

export interface UsableKeyword {
  keyword: string;
  /** `<entryId>:<source>` of the bullets whose job or project shows this keyword. Empty = only your skills list does. */
  bullets: string[];
}

export interface KeywordPanel {
  used: string[];
  usable: UsableKeyword[];
  /** Asked for, not in your data: shown as a gap and never added. */
  missing: string[];
}

export function supports(text: string, keyword: string): boolean {
  const term = findTerm(keyword);
  return term ? isSupported(term, text) : containsWord(text, keyword);
}

export const entryText = (e: SourceEntry): string => [...e.technologies, ...e.bullets.flatMap((b) => [b.text, b.impact])].join("\n");

export function keywordPanel(content: TailoredResume, source: SourceResume, keywords: LintReport["keywords"]): KeywordPanel {
  const entries = [...source.experience, ...source.projects];
  const shown = [...content.experience, ...content.projects];
  const all = sourceText(source);
  const usable = keywords.unused
    .filter((keyword) => supports(all, keyword))
    .map((keyword) => ({
      keyword,
      bullets: shown.flatMap((e) => {
        const from = entries.find((s) => s.id === e.id);
        return from && supports(entryText(from), keyword) ? e.bullets.map((b) => `${e.id}:${b.source}`) : [];
      }),
    }));
  return { used: keywords.used, usable, missing: keywords.missing };
}
