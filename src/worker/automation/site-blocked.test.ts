import { describe, expect, it } from "vitest";
import { isBlockFrame, isBlockPageText, SITE_BLOCKED_MESSAGE } from "@/domain/block-page";
import { emptyParkReason } from "@/domain/stop-reason";

const SMARTRECRUITERS =
  "Access is temporarily restricted. We detected unusual activity from your device or network. Reasons may include: rapid taps or clicks, JavaScript disabled or not working, Automated (bot) activity on your network, use of developer or inspection tools.";

describe("a block page", () => {
  it.each([SMARTRECRUITERS, "Access Denied. You don't have permission to access this server.", "Sorry, you have been blocked", "403 Forbidden", "Request blocked."])("is recognised: %s", (text) =>
    expect(isBlockPageText(text)).toBe(true),
  );
  it.each(["", "Apply for this job", "We restrict access to customer data. ".repeat(80), "You will build systems that detect unusual activity."])("is not an ordinary page", (text) =>
    expect(isBlockPageText(text)).toBe(false),
  );
  it("knows DataDome's outright block from its puzzle", () => {
    expect(isBlockFrame("https://geo.captcha-delivery.com/captcha/?initialCid=x&t=bv&s=1")).toBe(true);
    expect(isBlockFrame("https://geo.captcha-delivery.com/captcha/?initialCid=x&t=fe")).toBe(false);
  });
  it("is worded as blocked when parked", () => {
    expect(emptyParkReason({ reason: "UNKNOWN_FIELD", filled: 0, needs: 0, notes: [SITE_BLOCKED_MESSAGE] })).toBe("Blocked by the site");
  });
});
