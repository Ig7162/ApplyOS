import { fakeProofResult } from "@/test/proof";
import { describe, expect, it } from "vitest";
import { reviewCard } from "./review-card";

const counts = { filled: 16, ai: 3, needsYou: 1, skipped: 0 };

describe("reviewCard", () => {
  it("names why it stopped and the one action", () => {
    expect(reviewCard({ reason: "UNKNOWN_FIELD", counts })).toMatchObject({ why: "1 question", action: "Answer", filled: "19 filled" });
    expect(reviewCard({ reason: "FINAL_REVIEW", counts: null, proof: { proven: true, result: fakeProofResult(), attempt: 0, pictures: 0 } })).toMatchObject({ why: "Ready to submit", action: "Review", filled: null });
    expect(reviewCard({ reason: "LOGIN_REQUIRED", counts })).toMatchObject({ why: "Sign-in needed", action: "Open" });
  });
});
