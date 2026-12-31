/** The "Didn't finish" rows on Review: one reason and one thing to do each. Pure. */
import { failureWording } from "./failure-wording";

export type UnfinishedAction = "retry" | "check" | "posting";

export interface UnfinishedText {
  reason: string;
  action: UnfinishedAction;
}

export function unfinishedText(failureCode: string | null): UnfinishedText {
  // Submit may have gone through: never a one-tap retry from a list.
  if (failureCode === "SUBMIT_UNKNOWN") return { reason: "It may already have been submitted. Check your email first.", action: "check" };
  if (failureCode === "POSTING_CLOSED") return { reason: failureWording(failureCode), action: "posting" };
  const words = failureCode ? failureWording(failureCode) : "";
  // An unknown code is internal wording: never show it.
  return { reason: words && words !== failureCode ? words : "Something went wrong", action: "retry" };
}

/** Where a run that crashed in the night and started again stands now. */
export function restartedText(r: { status: string; failureCode: string | null; times: number }): string {
  const crashed = r.times > 1 ? `crashed ${r.times} times and started again` : "crashed and started again";
  if (r.status === "SUBMITTED") return `${crashed}, then finished`;
  if (r.status === "AWAITING_HUMAN" || r.failureCode === "PREPARED") return `${crashed}. It's saved for you`;
  if (r.status === "FAILED") return `${crashed}, but didn't finish`;
  return `${crashed}. It's still going`;
}
