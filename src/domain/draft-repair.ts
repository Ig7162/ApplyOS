/**
 * What can be kept of a draft that is too long or that says one thing too many. Pure. It only ever takes whole sentences
 * away and adds nothing, and the caller puts what is left through every check again.
 */

/** Ends in a full stop that does not end a sentence: "B.S.", "e.g.", "Inc.". */
const ABBREVIATION_END_RE = /(?:\b(?:[A-Za-z]\.){1,3}|\b(?:etc|inc|corp|ltd|co|vs|dr|mr|ms|mrs|jr|sr|no|st)\.)$/i;
/** Leans on the sentence before it, so it goes when that one does. */
const LEANS_RE = /^(this|that|these|those|it|its|the (project|app|application|system|platform|tool|site)|they|there|such|both|as a result|because of (this|that)|through (this|that|it)|in (that|this) (role|project|work)|while there|also)\b/i;

/** Whole sentences, each with the space or line break before it. Joined, they are the text. */
export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  for (const piece of text.split(/(?<=[.!?]["')\u201d\u2019]?)(?=\s)/)) {
    const last = out.at(-1);
    if (last !== undefined && ABBREVIATION_END_RE.test(last)) out[out.length - 1] = last + piece;
    else out.push(piece);
  }
  return out;
}

const wordsIn = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

/** The opening sentences that fit; null when no useful part does. */
export function trimDraft(text: string, limit: { words: number; chars?: number | undefined }): string | null {
  const fits = (t: string) => wordsIn(t) <= limit.words && (limit.chars === undefined || t.length <= limit.chars);
  if (fits(text)) return text;
  let kept = "";
  for (const s of sentencesOf(text)) {
    if (!fits((kept + s).trim())) break;
    kept += s;
  }
  kept = kept.trim();
  // Less than about a third of the room is a fragment, not an answer.
  const enough = wordsIn(kept) >= limit.words / 3 || (limit.chars !== undefined && kept.length >= limit.chars / 3);
  return kept !== "" && enough && /[.!?]["')\u201d\u2019]?$/.test(kept) ? kept : null;
}

const MIN_WORDS_LEFT = 25;

/** The draft without the sentences `refused` turns down; null when what is left is no longer an answer. */
export function dropSentences(text: string, refused: (sentence: string) => boolean): string | null {
  let dropped = 0;
  let lastGone = false;
  const kept = sentencesOf(text).filter((s) => {
    const gone = refused(s.trim()) || (lastGone && LEANS_RE.test(s.trim()));
    lastGone = gone;
    if (gone) dropped += 1;
    return !gone;
  });
  const left = kept.join("").trim();
  if (dropped === 0 || kept.length < 2 || wordsIn(left) < MIN_WORDS_LEFT || wordsIn(left) < wordsIn(text) / 2) return null;
  return left;
}
