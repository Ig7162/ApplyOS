import { describe, expect, it } from "vitest";
import { reconnectDelayMs, shouldAutoConnect, type AutoConnectInput } from "./live-reconnect";

const base: AutoConnectInput = { status: "RUNNING", conn: "idle", busy: false, userDisconnected: false, attempts: 0 };

describe("reconnectDelayMs", () => {
  it("follows the backoff schedule", () => {
    expect([0, 1, 2, 3, 4, 5].map(reconnectDelayMs)).toEqual([1000, 2000, 5000, 10000, 10000, 10000]);
  });
  it("is null once the budget is exhausted or the input is invalid", () => {
    expect(reconnectDelayMs(6)).toBeNull();
    expect(reconnectDelayMs(99)).toBeNull();
    expect(reconnectDelayMs(-1)).toBeNull();
    expect(reconnectDelayMs(1.5)).toBeNull();
    expect(reconnectDelayMs(Number.NaN)).toBeNull();
  });
});

describe("shouldAutoConnect", () => {
  it("connects when live with no connection", () => {
    expect(shouldAutoConnect(base)).toBe(true);
    expect(shouldAutoConnect({ ...base, status: "AWAITING_HUMAN", conn: "closed" })).toBe(true);
  });
  it("never connects in non-live states", () => {
    for (const status of ["SUBMITTED", "FAILED", "QUEUED"]) {
      expect(shouldAutoConnect({ ...base, status })).toBe(false);
    }
  });
  it("does not connect while connecting or connected", () => {
    expect(shouldAutoConnect({ ...base, conn: "connecting" })).toBe(false);
    expect(shouldAutoConnect({ ...base, conn: "connected" })).toBe(false);
  });
  it("does not connect while busy or after a user disconnect", () => {
    expect(shouldAutoConnect({ ...base, busy: true })).toBe(false);
    expect(shouldAutoConnect({ ...base, userDisconnected: true })).toBe(false);
  });
  it("stops when the retry budget is used up", () => {
    expect(shouldAutoConnect({ ...base, conn: "closed", attempts: 5 })).toBe(true);
    expect(shouldAutoConnect({ ...base, conn: "closed", attempts: 6 })).toBe(false);
  });
});
