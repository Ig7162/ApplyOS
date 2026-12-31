import { describe, expect, it } from "vitest";
import { restartedText, unfinishedText } from "./unfinished";

describe("didn't finish", () => {
  it("gives one reason and one thing to do", () => {
    expect(unfinishedText("RUNNER_LOST")).toEqual({ reason: "The browser stopped unexpectedly", action: "retry" });
    expect(unfinishedText("POSTING_CLOSED").action).toBe("posting");
  });

  it("never offers a retry when it may have been submitted, and never shows an internal code", () => {
    expect(unfinishedText("SUBMIT_UNKNOWN").action).toBe("check");
    expect(unfinishedText("SOME_NEW_CODE").reason).toBe("Something went wrong");
    expect(unfinishedText(null).reason).toBe("Something went wrong");
  });

  it("says what became of a run that crashed", () => {
    expect(restartedText({ status: "FAILED", failureCode: "PREPARED", times: 1 })).toBe("crashed and started again. It's saved for you");
    expect(restartedText({ status: "FAILED", failureCode: "RUN_TIMEOUT", times: 2 })).toBe("crashed 2 times and started again, but didn't finish");
    expect(restartedText({ status: "SUBMITTED", failureCode: null, times: 1 })).toMatch(/then finished$/);
  });
});
