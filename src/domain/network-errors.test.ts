import { describe, expect, it } from "vitest";
import { isTransientNavError } from "./network-errors";

describe("isTransientNavError", () => {
  it.each([
    "page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://job-boards.greenhouse.io/x/jobs/1",
    "page.goto: net::ERR_PROXY_CONNECTION_FAILED at https://a.example",
    "page.goto: net::ERR_NAME_NOT_RESOLVED at https://a.example",
    "net::ERR_CONNECTION_RESET",
    "net::ERR_CONNECTION_CLOSED",
    "net::ERR_TIMED_OUT",
    "net::ERR_NETWORK_CHANGED",
    "net::ERR_INTERNET_DISCONNECTED",
    "page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating to ...",
  ])("treats %s as transient", (m) => expect(isTransientNavError(m)).toBe(true));

  it.each([
    "page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://a.example",
    "page.goto: net::ERR_BLOCKED_BY_CLIENT",
    "Greenhouse application form not found on the page",
    "locator.fill: Timeout 5000ms exceeded.",
    "Candidate profile not found for this application",
    "",
  ])("treats %j as permanent", (m) => expect(isTransientNavError(m)).toBe(false));
});
