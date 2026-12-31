import { describe, expect, it, vi } from "vitest";
import { canDisconnect, cancelButton, dropConnection, handoffLine, type DisconnectRefs, leadAction, NOT_SUBMITTED } from "./live-controls";
import { shouldAutoConnect } from "./live-reconnect";

describe("disconnect", () => {
  it("is offered while connected, connecting or waiting to retry", () => {
    expect(canDisconnect("connected", false)).toBe(true);
    expect(canDisconnect("connecting", false)).toBe(true);
    expect(canDisconnect("closed", true)).toBe(true);
    expect(canDisconnect("closed", false)).toBe(false);
    expect(canDisconnect("idle", false)).toBe(false);
  });

  it("closes synchronously, clears the retry and detaches before the disconnect event can fire", () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const refs: DisconnectRefs = { rfb: { current: null }, retryTimer: { current: setTimeout(() => retry(), 1000) } };
    let attachedDuringClose: boolean | undefined;
    const disconnect = vi.fn(() => { attachedDuringClose = refs.rfb.current !== null; });
    refs.rfb.current = { disconnect };

    dropConnection(refs);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(attachedDuringClose).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(retry).not.toHaveBeenCalled();

    dropConnection(refs); // idempotent
    expect(disconnect).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("is not followed by an automatic reconnect", () => {
    expect(shouldAutoConnect({ status: "RUNNING", conn: "closed", busy: false, userDisconnected: true, attempts: 0 })).toBe(false);
  });
});

describe("cancel button", () => {
  it("shows Cancelling… and is disabled until the run is terminal", () => {
    expect(cancelButton({ status: "RUNNING", cancelling: false })).toEqual({ label: "Cancel run", disabled: false });
    expect(cancelButton({ status: "AWAITING_HUMAN", cancelling: false })).toEqual({ label: "Cancel run", disabled: false });
    expect(cancelButton({ status: "RUNNING", cancelling: true })).toEqual({ label: "Cancelling…", disabled: true });
    expect(cancelButton({ status: "FAILED", cancelling: true })).toEqual({ label: "Cancel run", disabled: true });
  });
});

describe("handoff line", () => {
  const base = { reason: "UNKNOWN_FIELD", detail: null, fallback: "The form asked something." };
  it("follows the number of required fields left", () => {
    expect(handoffLine({ ...base, requiredLeft: 2 })).toBe("2 required fields still need you.");
    expect(handoffLine({ ...base, requiredLeft: 1 })).toBe("1 required field still needs you.");
    // Only the final review has anything to press Submit on.
    expect(handoffLine({ ...base, requiredLeft: 0 })).toBe(base.fallback);
    expect(handoffLine({ ...base, reason: "FINAL_REVIEW", requiredLeft: 0 })).toContain("press Submit yourself");
  });
  it("keeps the reason for a CAPTCHA or without a report", () => {
    expect(handoffLine({ ...base, reason: "CAPTCHA", requiredLeft: 0 })).toBe(base.fallback);
    expect(handoffLine({ ...base, requiredLeft: null })).toBe(base.fallback);
  });
});

describe("the lead action of a waiting run", () => {
  const base = { reason: "CAPTCHA", controlling: false, requiredLeft: null, inline: false };

  it("is one thing per reason", () => {
    expect(leadAction(base)).toEqual({ action: "control", primary: true });
    expect(leadAction({ ...base, controlling: true })).toEqual({ action: "resume", primary: true });
    expect(leadAction({ ...base, reason: "FINAL_REVIEW" })).toEqual({ action: "submit", primary: true });
    expect(leadAction({ ...base, reason: "WORKDAY_ACCOUNT" })).toEqual({ action: "none", primary: false });
    expect(leadAction({ ...base, reason: "UNKNOWN_FIELD", requiredLeft: 2, inline: true })).toEqual({ action: "control", primary: false });
    expect(leadAction({ ...base, reason: "UNKNOWN_FIELD", requiredLeft: 0, inline: true })).toEqual({ action: "resume", primary: true });
  });
});

describe("the lead action at the final review while the user holds the browser", () => {
  const base = { reason: "FINAL_REVIEW", controlling: true, requiredLeft: 0, inline: false };

  it.each([
    [{ canSubmit: true }, { action: "submit-now", primary: true }],
    [{ canSubmit: false }, { action: "press", primary: false }],
    [{}, { action: "press", primary: false }],
    [{ submitBlocked: true }, { action: "press", primary: false }],
  ])("never leads with 'done' (%j)", (over, want) => {
    expect(leadAction({ ...base, ...over })).toEqual(want);
  });

  it("shows the worker's note of what is missing as it is", () => {
    const detail = `${NOT_SUBMITTED} Press the site's own Submit button. Still empty: Why us.`;
    expect(handoffLine({ reason: "FINAL_REVIEW", detail, fallback: "x", requiredLeft: 1 })).toBe(detail);
  });
});

describe("the lead action while Submit is locked", () => {
  it.each(["FINAL_REVIEW", "CAPTCHA", "LOGIN_REQUIRED", "UNKNOWN_FIELD"])("%s: no Submit and no control", (reason) => {
    expect(leadAction({ reason, controlling: false, requiredLeft: 2, inline: true, canSubmit: true, locked: true })).toEqual({ action: "none", primary: false });
  });
  it("answers given here can still be handed back", () => {
    expect(leadAction({ reason: "UNKNOWN_FIELD", controlling: false, requiredLeft: 0, inline: true, locked: true })).toEqual({ action: "resume", primary: true });
  });
});
