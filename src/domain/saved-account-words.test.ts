import { describe, expect, it } from "vitest";
import { whatsLeft } from "./batch-review";
import { preparedCard } from "./prepared-card";
import { emptyParkReason, statusLine, stopReason } from "./stop-reason";
import { ACCOUNT_NEED, accountNeed, accountNeedText, WORKDAY_ACCOUNT_STATUSES } from "./workday-account";

const parked = (savedAccount: (typeof WORKDAY_ACCOUNT_STATUSES)[number] | undefined, filled: number) =>
  ({ reason: "WORKDAY_ACCOUNT" as const, needs: [], notes: [], filled, humanTouched: false, savedAccount });

describe("what a saved Workday account changes in the words", () => {
  it("names what is really needed", () => {
    expect(ACCOUNT_NEED).toEqual({ PENDING_VERIFICATION: "Check your email to verify", ACTIVE: "Sign in with saved account", NEEDS_USER: "Needs you" });
    expect(accountNeed("WORKDAY_ACCOUNT", "ACTIVE")).toBe("Sign in with saved account");
    expect(accountNeed("LOGIN_REQUIRED", "NEEDS_USER")).toBe("Needs you");
    // A CAPTCHA or a question is still that, account or not.
    expect(accountNeed("CAPTCHA", "ACTIVE")).toBeNull();
    expect(accountNeed("UNKNOWN_FIELD", "ACTIVE")).toBeNull();
    expect(accountNeed("WORKDAY_ACCOUNT", undefined)).toBeNull();
  });

  it.each(WORKDAY_ACCOUNT_STATUSES)("never says an account is needed when one is saved (%s)", (status) => {
    const said = [
      stopReason({ reason: "WORKDAY_ACCOUNT", savedAccount: status }),
      emptyParkReason({ reason: "WORKDAY_ACCOUNT", needs: 0, savedAccount: status }),
      statusLine({ status: "AWAITING_HUMAN", reason: "WORKDAY_ACCOUNT", failureCode: null, savedAccount: status }).text,
      statusLine({ status: "FAILED", failureCode: "PREPARED", reason: null, parked: { ...parked(status, 0), needs: 0 } }).text,
      statusLine({ status: "FAILED", failureCode: "PREPARED", reason: null, parked: { ...parked(status, 3), needs: 0 } }).text,
      preparedCard(parked(status, 0)).title,
      preparedCard(parked(status, 3)).title,
      whatsLeft("WORKDAY_ACCOUNT", [], status),
    ];
    expect(said).toEqual(said.map(() => ACCOUNT_NEED[status]));
    const card = preparedCard(parked(status, 0));
    expect(card.sentence).not.toMatch(/needs an account|needs you to sign in/i);
  });

  it("keeps the old words with no saved account", () => {
    expect(stopReason({ reason: "WORKDAY_ACCOUNT" })).toBe("Workday account needed");
    expect(emptyParkReason({ reason: "WORKDAY_ACCOUNT", needs: 0 })).toBe("Needs an account");
    expect(whatsLeft("WORKDAY_ACCOUNT", [])).toBe("Workday account to approve");
  });

  it("counts them for the sign-in section", () => {
    expect(accountNeedText(["PENDING_VERIFICATION", "PENDING_VERIFICATION", "ACTIVE", undefined, "NEEDS_USER"]))
      .toBe("2 check your email · 1 sign in with saved account · 1 needs you");
    expect(accountNeedText([undefined])).toBe("");
  });
});
