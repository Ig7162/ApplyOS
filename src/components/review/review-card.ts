import type { ReviewItem } from "@/db/review-queue";
import { notTheForm } from "@/domain/ending";
import { stopAction, stopReason } from "@/domain/stop-reason";

export interface ReviewCardText {
  why: string;
  action: "Review" | "Answer" | "Open";
  filled: string | null;
}

/** The words on one "Needs you" row: a single action, named by what the user has to do. */
export function reviewCard({ reason, counts, proof, savedAccount }: Pick<ReviewItem, "reason" | "counts" | "proof" | "savedAccount">): ReviewCardText {
  return {
    why: stopReason({ reason, needsYou: counts?.needsYou, proven: proof?.proven, notApplication: notTheForm(proof), savedAccount }),
    action: stopAction(reason),
    filled: counts ? `${counts.filled + counts.ai} filled` : null,
  };
}
