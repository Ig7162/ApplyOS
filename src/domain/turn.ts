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

/** The review page's title. Its number is the one on the Review tab. */
export function turnHeadline(t: TurnCounts): string {
  const total = turnTotal(t);
  if (total === 0) return "Nothing is waiting";
  return t.ready === total ? `${total} ready for you` : `${total} waiting for you`;
}
