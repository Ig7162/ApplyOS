import { describe, expect, it } from "vitest";
import { classifyRunFailure, networkFailureMessage } from "./run-failure";

describe("classifyRunFailure", () => {
  it("retries runner start failures and network errors", () => {
    expect(classifyRunFailure("CONTAINER_START_FAILED", "runner not healthy within 60000ms")).toEqual({ code: "CONTAINER_START_FAILED", transient: true });
    expect(classifyRunFailure("NETWORK_ERROR", "x")).toEqual({ code: "NETWORK_ERROR", transient: true });
  });
  it("re-labels transient navigation errors as NETWORK_ERROR", () => {
    expect(classifyRunFailure("AUTOMATION_ERROR", "page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://x")).toEqual({ code: "NETWORK_ERROR", transient: true });
  });
  it("fails permanent problems immediately", () => {
    expect(classifyRunFailure("AUTOMATION_ERROR", "Greenhouse application form not found on the page").transient).toBe(false);
    expect(classifyRunFailure("AUTOMATION_ERROR", "Candidate profile not found for this application").transient).toBe(false);
    for (const c of ["CANCELLED", "RUN_TIMEOUT", "HUMAN_TIMEOUT", "WORKER_LOST", "WORKER_SHUTDOWN", "RUNNER_LOST"] as const) {
      expect(classifyRunFailure(c, "page.goto: net::ERR_TUNNEL_CONNECTION_FAILED").transient).toBe(false);
    }
  });
  it("words the final message", () => {
    expect(networkFailureMessage(5)).toMatch(/^Couldn't reach the job site through the egress proxy after 5 tries/);
  });
});
