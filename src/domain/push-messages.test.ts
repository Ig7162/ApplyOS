import { describe, expect, it } from "vitest";
import { finishWorkdayMessage } from "./push-messages";
import { isWorkdayFinishDetail, WORKDAY_MESSAGES } from "./workday-account";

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
