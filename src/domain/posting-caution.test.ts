import { describe, expect, it } from "vitest";
import { cautionsIn, cautionLine } from "./posting-caution";
import { extractJobSignals } from "./job-signals";

describe("cautionsIn", () => {
  it.each([
    ["You must pay a $50 fee before training starts.", "PAY_UPFRONT"],
    ["A training fee of $200 is required.", "PAY_UPFRONT"],
    ["Please pay the registration fee to continue.", "PAY_UPFRONT"],
    ["Include your Social Security Number with your resume when you email us.", "ID_UPFRONT"],
    ["Send your bank account details to apply.", "ID_UPFRONT"],
    ["Interviews are held on Telegram.", "CHAT_ONLY"],
    ["Message our hiring manager on WhatsApp to apply.", "CHAT_ONLY"],
    ["We will mail a check so you can buy equipment.", "MONEY_HANDLING"],
    ["You will purchase gift cards for clients.", "MONEY_HANDLING"],
    ["We train you and then market your resume to clients.", "STAFFING_FARM"],
    ["Pay after placement: 15% of your salary.", "STAFFING_FARM"],
  ])("flags %s", (text, code) => {
    expect(cautionsIn(text)).toContain(code);
  });

  it.each([
    "We will never ask you to pay a fee or send your bank details.",
    "Beware of scams: recruiters who contact you on WhatsApp are not from us.",
    "After an offer, you will provide your Social Security number for the background check.",
    "Build integrations with WhatsApp and Telegram for our customers.",
    "You will pay close attention to detail and design payment APIs that move funds.",
    "Our product lets people send money and buy gift cards online.",
    "There is no application fee.",
  ])("stays quiet about: %s", (text) => {
    expect(cautionsIn(text)).toEqual([]);
  });

  it("words it as a caution, and travels with the posting's signals", () => {
    expect(cautionLine(["PAY_UPFRONT", "CHAT_ONLY"])).toBe("Be careful: it may ask you to pay up front, and it hires through a chat app.");
    expect(cautionLine([])).toBeNull();
    expect(extractJobSignals("Pay the application fee of $30.").caution).toEqual(["PAY_UPFRONT"]);
    expect(extractJobSignals("Java").caution).toBeUndefined();
  });
});
