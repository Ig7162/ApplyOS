import { describe, expect, it } from "vitest";
import { FAILURE_CODES } from "./application-transition";
import { failureWording } from "./failure-wording";

describe("failureWording", () => {
  it("has plain words for every code", () => {
    for (const code of FAILURE_CODES) expect(failureWording(code)).not.toBe(code);
    expect(failureWording("RUNNER_LOST")).toBe("The browser stopped unexpectedly");
    expect(failureWording("HUMAN_TIMEOUT")).toBe("Timed out waiting for you");
  });
  it("shows an unknown code as it is", () => {
    expect(failureWording("SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(failureWording("toString")).toBe("toString");
  });
});
