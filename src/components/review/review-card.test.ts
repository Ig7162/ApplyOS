import { describe, expect, it } from "vitest";
import { reviewCard } from "./review-card";

const counts = { filled: 16, ai: 3, needsYou: 1, skipped: 0 };

describe("reviewCard", () => {
  it("names the badge and the one action from the reason", () => {
    expect(reviewCard({ reason: "UNKNOWN_FIELD", counts })).toMatchObject({ badge: "1 question", action: "Review", filled: "19 filled" });
    expect(reviewCard({ reason: "FINAL_REVIEW", counts: null })).toMatchObject({ badge: "Final review", action: "Review", filled: null });
    expect(reviewCard({ reason: "LOGIN_REQUIRED", counts })).toMatchObject({ badge: "Sign-in", action: "Open" });
  });
});
