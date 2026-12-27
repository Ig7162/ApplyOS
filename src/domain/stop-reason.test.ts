import { describe, expect, it } from "vitest";
import { statusLine, stopAction, stopReason } from "./stop-reason";

describe("stopReason", () => {
  it.each([
    [{ reason: "FINAL_REVIEW" }, "Filled, not checked yet"],
    [{ reason: "FINAL_REVIEW", proven: true }, "Ready to submit"],
    [{ reason: "CAPTCHA" }, "CAPTCHA"],
    [{ reason: "LOGIN_REQUIRED" }, "Sign-in needed"],
    [{ reason: "WORKDAY_ACCOUNT" }, "Workday account needed"],
    [{ reason: "UNKNOWN_FIELD", needsYou: 1 }, "1 question"],
    [{ reason: "UNKNOWN_FIELD", needsYou: 3 }, "3 questions"],
    [{ reason: "UNKNOWN_FIELD" }, "Questions for you"],
    [{ reason: "UNKNOWN_FIELD", labels: ["Unofficial transcript"] }, "Transcript upload"],
    [{ reason: "UNKNOWN_FIELD", labels: ["Transcript", "Why us?"] }, "2 questions"],
    [{ reason: null }, "Waiting for you"],
  ] as const)("%j reads %s", (facts, words) => expect(stopReason(facts)).toBe(words));

  it("names one verb per stop", () => {
    expect([stopAction("FINAL_REVIEW"), stopAction("UNKNOWN_FIELD"), stopAction("CAPTCHA"), stopAction(null)]).toEqual(["Review", "Answer", "Open", "Open"]);
  });
});

describe("statusLine", () => {
  const base = { reason: null, failureCode: null } as const;

  it("gives each stage one line and one colour", () => {
    expect(statusLine({ ...base, status: "RUNNING" })).toEqual({ text: "Filling now", tone: "active" });
    expect(statusLine({ ...base, status: "QUEUED", tonight: true })).toEqual({ text: "Queued for tonight", tone: "prepared" });
    expect(statusLine({ ...base, status: "FAILED", failureCode: "PREPARED", needsYou: 2 })).toEqual({ text: "Needs an answer · 2 questions", tone: "prepared" });
    expect(statusLine({ ...base, status: "SUBMITTED", submittedOn: "Dec 22" })).toEqual({ text: "Submitted · Dec 22", tone: "submitted" });
    expect(statusLine({ ...base, status: "FAILED", failureCode: "NETWORK_ERROR" })).toEqual({ text: "Couldn't reach the job site", tone: "failed" });
    expect(statusLine({ ...base, status: "FAILED", failureCode: "CANCELLED" })).toEqual({ text: "Cancelled", tone: "prepared" });
  });

  it("never shows an internal code", () => {
    expect(statusLine({ ...base, status: "FAILED", failureCode: "SOME_NEW_CODE" }).text).toBe("Something went wrong");
  });
});

describe("a held queued job", () => {
  it("says it is not ready", () => {
    expect(statusLine({ status: "QUEUED", reason: null, failureCode: null, notReady: true }).text).toBe("Not ready yet");
  });
});
