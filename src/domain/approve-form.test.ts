import { describe, expect, it } from "vitest";
import { mayApprove, nextUp } from "./approve-form";

const saved = { reason: "FINAL_REVIEW" as const, needs: [], notes: [], filled: 12, proof: { proven: true } };

describe("Looks good", () => {
  it("is offered for a filled form with nothing left to answer", () => {
    expect(mayApprove(saved)).toBe(true);
    expect(mayApprove({ ...saved, proof: null })).toBe(true);
  });

  it.each([
    ["a question is open", { needs: ["GPA"], reason: "UNKNOWN_FIELD" as const }],
    ["nothing was filled", { filled: 0 }],
    ["it stopped at a sign-in", { reason: "LOGIN_REQUIRED" as const }],
    ["the posting closed", { postingClosed: true }],
    ["it is only an email box", { proof: { proven: false, result: { problems: ["NOT_APPLICATION" as const] } } }],
  ])("is not offered when %s", (_name, over) => {
    expect(mayApprove({ ...saved, ...over })).toBe(false);
  });
});

describe("after a Submit", () => {
  it("goes to the next open form, a checked one first, with how many are left", () => {
    const open = [{ id: "a", company: "Acme", ready: false }, { id: "b", company: "Beta", ready: true }];
    expect(nextUp({ open, saved: 7 })).toEqual({ href: "/applications/b/ready", label: "Next: Beta, 9 left" });
    expect(nextUp({ open: [open[0]!], saved: 0 })?.label).toBe("Next: Acme, the last one");
  });

  it("goes to the saved ones when none is open, and nowhere when all are done", () => {
    expect(nextUp({ open: [], saved: 4 })).toEqual({ href: "/review/batch", label: "Next: 4 saved forms" });
    expect(nextUp({ open: [], saved: 0 })).toBeNull();
  });
});
