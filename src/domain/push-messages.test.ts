import { describe, expect, it } from "vitest";
import { finishWorkdayMessage, refilledMessage } from "./push-messages";
import { isWorkdayFinishDetail, WORKDAY_MESSAGES } from "./workday-account";

describe("refilledMessage", () => {
  it("says to submit only when nothing changed since the user read it", () => {
    const ref = { applicationId: "a", company: "Acme", role: "Engineer" };
    expect(refilledMessage(ref, 0)).toEqual({ title: "Acme: ready to submit", body: "Engineer", url: "/applications/a/ready" });
    expect(refilledMessage(ref, 1).title).toBe("Acme: 1 answer changed, look again");
    expect(refilledMessage(ref, 3).title).toBe("Acme: 3 answers changed, look again");
  });
});

describe("finishWorkdayMessage", () => {
  it("says what is left, with the company and role only", () => {
    expect(finishWorkdayMessage({ applicationId: "a", company: "NVIDIA", role: "Engineer" })).toEqual({
      title: "NVIDIA: finish the Workday account", body: "Engineer", url: "/applications/a/live",
    });
    const detail = WORKDAY_MESSAGES.finishTerms("NVIDIA");
    expect(isWorkdayFinishDetail(detail)).toBe(true);
    expect(isWorkdayFinishDetail(WORKDAY_MESSAGES.verify)).toBe(false);
    expect(WORKDAY_MESSAGES.finishTerms(undefined)).toContain("The Workday form");
  });
});
