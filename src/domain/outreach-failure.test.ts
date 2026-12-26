import { describe, expect, it } from "vitest";
import { plainSendFailure } from "./outreach-failure";

describe("plainSendFailure", () => {
  it("drops server reply numbers and keeps the sentence", () => {
    expect(plainSendFailure("Rejected by the mail server (SMTP 550).")).toBe("Rejected by the mail server.");
    expect(plainSendFailure("SMTP 550")).toBe("Sending failed unexpectedly.");
  });

  it("leaves other reasons as they are", () => {
    const unknown = "The connection to the mail server was interrupted. It may or may not have been delivered.";
    expect(plainSendFailure(unknown)).toBe(unknown);
  });
});
