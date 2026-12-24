import type { ApplicationStatus } from "@/db/schema";

/** What the tailored-resume card says and offers, given where the application stands. Pure. */

export interface CardInput {
  status: ApplicationStatus;
  failureCode: string | null;
  /** `application_tailoring.resume_used`. */
  resumeUsed: string | null;
  /** A tailored resume has been written for this application. */
  hasResume: boolean;
  /** Automatic submission pressed Submit once without a confirmed result. */
  submitAttempted: boolean;
}

export type CardState =
  /** Waiting for the user: approving swaps it onto the open form. */
  | { kind: "swap"; message: string | null }
  | { kind: "reopen"; message: string | null }
  /** `mustConfirm`: the "I checked it did not go through" box is required. */
  | { kind: "retry"; message: string | null; mustConfirm: boolean }
  | { kind: "submitted"; message: string }
  | { kind: "none"; message: string | null };

const LAST_ORIGINAL = "The last run uploaded your original resume.";

export function tailoredCardState(input: CardInput): CardState {
  const { status, failureCode, resumeUsed, hasResume } = input;
  const original = resumeUsed === "ORIGINAL";
  if (status === "SUBMITTED") {
    if (resumeUsed === "TAILORED" || resumeUsed === "SWAPPED") return { kind: "submitted", message: "Submitted with your tailored resume." };
    if (original || (resumeUsed === null && hasResume)) return { kind: "submitted", message: "Already submitted with your original resume." };
    return resumeUsed === null ? { kind: "none", message: null } : { kind: "submitted", message: "Already submitted." };
  }
  if (status === "AWAITING_HUMAN") {
    const onForm = ["TAILORED", "SWAPPED", "SWAPPING", "SWAP_WAITING"].includes(resumeUsed ?? "");
    if (onForm) return { kind: "swap", message: null };
    return { kind: "swap", message: `${original ? "This run uploaded your original resume. " : ""}Approve to swap it onto the open form.` };
  }
  if (status === "FAILED") {
    const message = original ? LAST_ORIGINAL : null;
    if (failureCode === "PREPARED" && !input.submitAttempted) return { kind: "reopen", message };
    return { kind: "retry", message, mustConfirm: failureCode === "SUBMIT_UNKNOWN" || input.submitAttempted };
  }
  if (status === "RUNNING") return { kind: "none", message: "A run is filling the form. If it pauses for you, you can swap the resume then." };
  return { kind: "none", message: hasResume ? "Approve before the run starts and it uploads this version." : null };
}
