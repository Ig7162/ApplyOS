/** What is waiting for the user, counted once for the headline, the badge, the morning summary and its notification. Pure. */
import type { HumanReason } from "./application-transition";
import { endingOf, notTheForm, type Ending } from "./ending";
import type { ProofResult } from "./proof";

export interface TurnCounts {
  /** Filled and proven: only Submit is left. */
  ready: number;
  /** Filled, but the check could not prove it. Never called ready. */
  check: number;
  answer: number;
  signIn: number;
}

/** "Can't be done here" is nobody's turn: those are listed under "Didn't finish". */
export function countTurn(endings: readonly (Ending | null)[]): TurnCounts {
  const of = (e: Ending) => endings.filter((x) => x === e).length;
  return { ready: of("READY"), check: of("CHECK"), answer: of("ANSWER"), signIn: of("SIGN_IN") };
}

/**
 * The words every screen counts with.
 * Waiting for you: open in the browser or saved, and something you do can move it on.
 * Ready to submit: waiting for you, filled and proven; only Submit is left.
 * Filled form: waiting for you, with something filled in, that can be reviewed (includes every ready one).
 */
export type Shelf = "waiting" | "closed" | "archived" | "cant";

/** Where a saved application is listed. Only "waiting" ones are counted. `sent`: a Submit press is on record. */
export function shelfOf(x: { ending: Ending | null; postingClosed?: boolean; archived?: boolean; sent?: boolean }): Shelf {
  if (x.sent) return "waiting";
  if (x.postingClosed) return "closed";
  if (x.archived) return "archived";
  return x.ending === "CANT" ? "cant" : "waiting";
}

export function isFilledForm(x: { mode: "waiting" | "prepared"; reason: HumanReason | null; ending: Ending | null; filled?: number | undefined; postingClosed?: boolean; archived?: boolean; sent?: boolean }): boolean {
  if (x.ending === null || x.ending === "CANT" || shelfOf(x) !== "waiting") return false;
  // An open browser is reviewed as a form only once the run has reached the review.
  if (x.mode === "waiting") return x.reason === "FINAL_REVIEW" && x.filled !== 0;
  if (x.filled !== undefined) return x.filled > 0;
  // No report left to count: a wall is not taken for a filled form.
  return x.reason === null || x.reason === "FINAL_REVIEW" || x.reason === "UNKNOWN_FIELD";
}

export const turnTotal = (t: TurnCounts): number => t.ready + t.check + t.answer + t.signIn;

/** A form still open in the browser, as the review list knows it. */
export function waitingEnding(item: { reason: HumanReason | null; counts: { needsYou: number; filled: number; ai: number } | null; proof?: { proven: boolean; result?: Pick<ProofResult, "problems"> } | null | undefined }): Ending | null {
  const { reason, counts } = item;
  return endingOf({
    status: "AWAITING_HUMAN", reason, proven: item.proof?.proven, notApplication: notTheForm(item.proof),
    needs: reason === "UNKNOWN_FIELD" ? (counts?.needsYou ?? 0) : 0,
    ...(counts ? { filled: counts.filled + counts.ai } : {}),
  })?.ending ?? null;
}

/** "7 ready, 1 to check, 3 need an answer". Empty when nothing waits. */
export function turnText(t: TurnCounts): string {
  return [
    t.ready > 0 && `${t.ready} ready`,
    t.check > 0 && `${t.check} to check`,
    t.answer > 0 && `${t.answer} ${t.answer === 1 ? "needs" : "need"} an answer`,
    t.signIn > 0 && `${t.signIn} ${t.signIn === 1 ? "needs" : "need"} a sign-in or check`,
  ].filter(Boolean).join(", ");
}

/** "24 ready to submit · 100 filled, not checked · ...": how the headline's number splits up. */
export function turnBreakdown(t: TurnCounts): string {
  return [
    t.ready > 0 && `${t.ready} ready to submit`,
    t.check > 0 && `${t.check} filled, not checked yet`,
    t.answer > 0 && `${t.answer} ${t.answer === 1 ? "needs" : "need"} an answer`,
    t.signIn > 0 && `${t.signIn} ${t.signIn === 1 ? "needs" : "need"} a sign-in or check`,
  ].filter(Boolean).join(" · ");
}

/** The review page's title. Its number is the one on the Review tab and the Applications chip. */
export function turnHeadline(t: TurnCounts): string {
  const total = turnTotal(t);
  if (total === 0) return "Nothing is waiting";
  const what = total === 1 ? "application" : "applications";
  return t.ready === total ? `${total} ${what} ready to submit` : `${total} ${what} waiting for you`;
}
