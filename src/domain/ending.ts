/**
 * Where an application stands for the user, derived once for Review, Applications, the live page and the question
 * screen. Statuses and failure codes underneath are unchanged. Pure.
 */
import type { HumanReason } from "./application-transition";
import { isPrivacyGateNotes, isSiteBlockedNotes } from "./block-page";
import type { ProofResult } from "./proof";

export type Ending = "READY" | "CHECK" | "ANSWER" | "SIGN_IN" | "CANT";

export const ENDING_TITLES: Readonly<Record<Ending, string>> = {
  READY: "Ready to submit",
  CHECK: "Filled, not checked yet",
  ANSWER: "Needs an answer",
  SIGN_IN: "Needs you to sign in or pass a check",
  CANT: "Can't be done here",
};
export const ENDING_ORDER: readonly Ending[] = ["READY", "CHECK", "ANSWER", "SIGN_IN", "CANT"];
export const NOT_THE_FORM = "Only a sign-in or contact step was filled, not the application.";
export const FINISHING = "Finishing in the background";
export const ANSWERED = "Answered. Finishing it now";

export interface EndingInput {
  status: "QUEUED" | "RUNNING" | "AWAITING_HUMAN" | "SUBMITTED" | "FAILED";
  failureCode?: string | null;
  /** The handoff's (or the park's) reason. */
  reason?: HumanReason | null;
  /** Required questions still open. */
  needs?: number;
  /** Fields the run filled (run report), where the caller has it. 0 is never "filled". */
  filled?: number | undefined;
  /** A current proof of the page with everything proven (domain/proof.ts). Absent = not checked: never "Ready". */
  proven?: boolean | undefined;
  /** The page that was checked is not the application (`notTheForm`). */
  notApplication?: boolean | undefined;
  /** The site refuses this browser. */
  blocked?: boolean;
  /** A notice on the site that only the user can agree to. */
  notice?: boolean;
  postingClosed?: boolean;
  /** Queued again by itself. */
  autoReturn?: boolean;
}

export interface EndingView {
  ending: Ending;
  sentence: string;
  action: string;
}

const view = (ending: Ending, sentence: string, action: string): EndingView => ({ ending, sentence, action });

/** Whether a stored check says the page was no application. */
export const notTheForm = (proof: { result?: Pick<ProofResult, "problems"> } | null | undefined): boolean => proof?.result?.problems.includes("NOT_APPLICATION") === true;

/** A prepared application's ending, from its row. */
export const preparedEnding = (p: { reason: HumanReason | null; needs: readonly string[]; notes: readonly string[]; postingClosed?: boolean; filled?: number | undefined; proof?: { proven: boolean; result?: Pick<ProofResult, "problems"> } | null | undefined }): EndingView =>
  endingOf({
    status: "FAILED", failureCode: "PREPARED", reason: p.reason, needs: p.needs.length, filled: p.filled, proven: p.proof?.proven, notApplication: notTheForm(p.proof), blocked: isSiteBlockedNotes(p.notes), notice: isPrivacyGateNotes(p.notes),
    ...(p.postingClosed ? { postingClosed: true } : {}),
  })!;

/** Whether a prepared application with every question answered carries on by itself (domain/auto-return.ts). */
export const returnsByItself = (p: { reason: HumanReason | null; notes: readonly string[] }): boolean =>
  preparedEnding({ ...p, needs: ["x"] }).ending === "ANSWER" && !p.notes.some((n) => n.startsWith("The site did not accept your answer"));

/** Null = nothing to say: still working, submitted, or discarded. */
export function endingOf(i: EndingInput): EndingView | null {
  if (i.status === "SUBMITTED" || i.status === "QUEUED" || i.status === "RUNNING") return null;
  if (i.status === "FAILED") {
    switch (i.failureCode) {
      case "PREPARED": break;
      case "CANCELLED": return null;
      case "SUBMIT_UNKNOWN": return view("CANT", "It may already have been submitted.", "Check your email");
      case "POSTING_CLOSED": return view("CANT", "The posting has closed.", "View posting");
      default: return view("CANT", "ApplyOS couldn't complete this one.", "Retry");
    }
  }
  if (i.blocked) return view("CANT", "The site blocks automated browsers.", "Open the posting");
  if (i.status === "FAILED" && i.postingClosed) return view("CANT", "The posting has closed.", "View posting");
  const parked = i.status === "FAILED";
  if (i.notice) return view("SIGN_IN", "The site asks you to agree to its notice first.", parked ? "Open it when you're ready" : "Open live view");
  if (i.reason === "LOGIN_REQUIRED" || i.reason === "WORKDAY_ACCOUNT" || i.reason === "CAPTCHA") {
    const what = i.reason === "CAPTCHA" ? "The site asks for a human check." : "The site needs you to sign in.";
    return view("SIGN_IN", what, parked ? "Open it when you're ready" : "Open live view");
  }
  if ((i.needs ?? 0) > 0) return view("ANSWER", i.needs === 1 ? "One question is waiting for you." : `${i.needs} questions are waiting for you.`, "Answer");
  // Rows parked wrongly before the run checked for itself: nothing filled is not a filled form.
  if (i.reason === "FINAL_REVIEW" && i.filled === 0) return view("ANSWER", "Nothing on the form was filled.", parked ? "Open & finish" : "Open live view");
  if (i.reason === "FINAL_REVIEW" && i.notApplication) return view("SIGN_IN", NOT_THE_FORM, parked ? "Open & finish" : "Open live view");
  if (i.reason === "FINAL_REVIEW") {
    return i.proven
      ? view("READY", "Every required answer is checked.", parked ? "Open & finish" : "Review and submit")
      : view("CHECK", "The form is filled but hasn't been checked.", parked ? "Open & check" : "Look it over");
  }
  return view("ANSWER", "Something on the form needs you.", parked ? "Open & finish" : "Open live view");
}
