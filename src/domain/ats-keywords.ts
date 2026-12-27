/**
 * Which of a posting's technology keywords the parsed resume text contains. Pure. A keyword that is absent is only ever
 * reported as a gap: nothing here suggests claiming experience the resume does not show.
 */
import { isSupported, mentions, termsIn } from "./resume-terms";

export interface KeywordCheck {
  /** Written in the resume (or a listed spelling of it). */
  found: string[];
  /** Not written, but something that is written implies it; a literal keyword search would still miss it. */
  implied: string[];
  missing: string[];
}

export function checkKeywords(resumeText: string, postingText: string): KeywordCheck {
  const out: KeywordCheck = { found: [], implied: [], missing: [] };
  for (const term of termsIn(postingText)) {
    // Capitalisation is ignored for the candidate's own text, as keyword searches do.
    if (mentions(resumeText, { ...term, caseSensitive: false })) out.found.push(term.name);
    else if (isSupported(term, resumeText)) out.implied.push(term.name);
    else out.missing.push(term.name);
  }
  return out;
}
