import type { ReviewItem } from "@/db/review-queue";

export interface ReviewCardText {
  badge: string;
  note: string;
  action: "Review" | "Open";
  filled: string | null;
}

/** The words on one "Needs you" card: a single action, named by what the user has to do. */
export function reviewCard({ reason, counts }: Pick<ReviewItem, "reason" | "counts">): ReviewCardText {
  const filled = counts ? `${counts.filled + counts.ai} filled` : null;
  const open = counts?.needsYou ?? 0;
  switch (reason) {
    case "FINAL_REVIEW":
      return { badge: "Final review", note: "Ready for you to press Submit", action: "Review", filled };
    case "UNKNOWN_FIELD":
      return { badge: open === 1 ? "1 question" : open > 1 ? `${open} questions` : "Questions", note: "Has questions for you", action: "Review", filled };
    case "CAPTCHA":
      return { badge: "CAPTCHA", note: "CAPTCHA to solve", action: "Open", filled };
    case "WORKDAY_ACCOUNT":
      return { badge: "Workday account", note: "Needs a Workday account", action: "Open", filled };
    case "LOGIN_REQUIRED":
      return { badge: "Sign-in", note: "Wants a sign-in before it continues", action: "Open", filled };
    default:
      return { badge: "Waiting", note: "Waiting for you", action: "Open", filled };
  }
}
