import { describe, expect, it } from "vitest";
import { fakeProofResult } from "@/test/proof";
import { proofView } from "./proof-view";

const stored = { result: { ...fakeProofResult(true), attempt: 1 }, proven: true, attempt: 1, pictures: 2 };
const of = { userId: "11111111-1111-4111-8111-111111111111", applicationId: "22222222-2222-4222-8222-222222222222", timeZone: "UTC" };

describe("what the screens show of a proof", () => {
  it("links the pictures with a signed, short-lived address", () => {
    const view = proofView(stored, { ...of, signingSecret: "s".repeat(32) });
    expect(view.pictures).toHaveLength(2);
    expect(view.pictures[0]).toMatch(/^\/api\/files\//);
    expect(view.line).toMatch(/required answers? checked/);
  });

  it("has no picture without a secret (demo mode passes none)", () => {
    expect(proofView(stored, of).pictures).toEqual([]);
  });
});
