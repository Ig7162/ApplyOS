/**
 * The posting's keywords as the review screen shows them. Pure. A keyword may only be put into a bullet when that
 * bullet's own data supports it (see bulletBacking).
 */
import { bulletBacking, sourceText, type SourceResume } from "./resume-facts";
import type { LintReport } from "./resume-lint";
import type { TailoredResume } from "./resume-tailor";
import { containsWord, findTerm, isSupported } from "./resume-terms";

export interface UsableKeyword {
  keyword: string;
  /** `<entryId>:<source>` of the bullets whose own data shows this keyword. Empty = it can only go under Skills. */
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
        return from ? e.bullets.filter((b) => supports(bulletBacking(from, b.source), keyword)).map((b) => `${e.id}:${b.source}`) : [];
      }),
    }));
  return { used: keywords.used, usable, missing: keywords.missing };
}
