/**
 * What a prepared application's card says, each thing once. Pure, client safe. `heading` is the card's own title and
 * sentence; `extras` are the lines under them: nothing that the title or the sentence already says.
 */
import type { HumanReason } from "./application-transition";
import { isNoticeGate, isSiteBlockedNotes, NOTICE_GATE_PREFIX, noticeGateNote, PRIVACY_GATE_MESSAGE, SITE_BLOCKED_MESSAGE } from "./block-page";
import { preparedEnding } from "./ending";
import { emptyParkReason } from "./stop-reason";

export interface PreparedCardFacts {
  reason: HumanReason | null;
  needs: readonly string[];
  notes: readonly string[];
  filled?: number | undefined;
  humanTouched: boolean;
  proof?: { proven: boolean } | null | undefined;
}

export interface PreparedCardText {
  title: string;
  sentence: string;
  extras: string[];
  /** "If you pressed Submit yourself, check your email first." */
  checkEmail: boolean;
}

const WHEN_READY = "Open it when you're ready";
const fold = (text: string): string => text.toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The lines of `lines` that say something not already said, in order. */
export function unsaid(lines: readonly string[], said: readonly string[]): string[] {
  const seen = said.map((s) => ` ${fold(s)} `);
  return lines.filter((line) => {
    const f = fold(line);
    if (!f || seen.some((s) => s.includes(` ${f} `))) return false;
    seen.push(` ${f} `);
    return true;
  });
}

function noticeSentence(note: string): string {
  if (note === PRIVACY_GATE_MESSAGE) return PRIVACY_GATE_MESSAGE;
  const name = note.slice(NOTICE_GATE_PREFIX.length).replace(/^[:.\s]+/, "").replace(/[.\s]+$/, "");
  return name ? `The site asks you to agree to its ${name} first.` : "The site asks you to agree to its notice first.";
}

export function preparedCard(item: PreparedCardFacts): PreparedCardText {
  const notice = noticeGateNote(item.notes);
  const empty = emptyParkReason({ reason: item.reason, filled: item.filled, needs: item.needs.length, notes: item.notes });
  const view = preparedEnding(item);
  const blocked = isSiteBlockedNotes(item.notes);
  // The boxes in front of a sign-in are not the application: what comes after it has not been seen, let alone filled.
  const behindSignIn = item.reason === "LOGIN_REQUIRED" || item.reason === "WORKDAY_ACCOUNT";
  const before = behindSignIn && empty === null ? (item.filled ?? 0) : 0;
  const title = empty ?? (behindSignIn ? "Not filled yet: it needs you to sign in" : "The form is saved for you");
  const sentence = notice
    ? noticeSentence(notice)
    : blocked
      ? SITE_BLOCKED_MESSAGE
      : `${view.sentence}${view.action === WHEN_READY ? ` ${WHEN_READY}.` : ""}`;
  // A notice, and a block page, are the whole story: their notes are the sentence again.
  const needs = !notice && item.needs.length > 0 ? [`Needs: ${item.needs.join(", ")}`] : [];
  const notes = item.notes.filter((n) => !isNoticeGate(n) && !(blocked && isSiteBlockedNotes([n])));
  const beforeWall = before > 0 ? [`Only the ${before === 1 ? "box" : `${before} boxes`} before the sign-in ${before === 1 ? "is" : "are"} filled.`] : [];
  const atWall = item.reason === "CAPTCHA" || item.reason === "LOGIN_REQUIRED" || item.reason === "WORKDAY_ACCOUNT";
  return {
    title,
    sentence,
    extras: unsaid([...beforeWall, ...needs, ...notes], [title, sentence]),
    checkEmail: item.humanTouched && item.filled !== 0 && !notice && !blocked && !(atWall && !item.filled),
  };
}
