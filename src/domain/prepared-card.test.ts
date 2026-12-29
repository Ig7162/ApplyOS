import { describe, expect, it } from "vitest";
import { noticeGateMessage, SITE_BLOCKED_MESSAGE } from "./block-page";
import { MORE_PAGES, preparedCard, type PreparedCardFacts } from "./prepared-card";

const item = (over: Partial<PreparedCardFacts>): PreparedCardFacts => ({ reason: "UNKNOWN_FIELD", needs: [], notes: [], humanTouched: true, filled: 0, ...over });

describe("a prepared card says each thing once", () => {
  it("a notice: one title, one sentence naming it, nothing else", () => {
    const card = preparedCard(item({ notes: [noticeGateMessage("Privacy Notice and Security Agreement")] }));
    expect(card).toEqual({
      title: "Agree to the site's notice first",
      sentence: "The site asks you to agree to its Privacy Notice and Security Agreement first.",
      extras: [],
      checkEmail: false,
    });
  });

  it.each(["CAPTCHA", "LOGIN_REQUIRED", "WORKDAY_ACCOUNT"] as const)("%s on the first page: no repeat and no email line", (reason) => {
    const card = preparedCard(item({ reason }));
    expect(card.extras).toEqual([]);
    expect(card.checkEmail).toBe(false);
  });

  it.each(["LOGIN_REQUIRED", "WORKDAY_ACCOUNT"] as const)("%s after a few boxes is not called a saved form", (reason) => {
    const card = preparedCard(item({ reason, filled: 2 }));
    expect(card.title).toBe("Not filled yet: it needs you to sign in");
    expect(card.extras).toEqual(["Only the 2 boxes before the sign-in are filled."]);
    expect(preparedCard(item({ reason: "FINAL_REVIEW", filled: 2 })).title).toBe("Filled, not checked yet");
    expect(preparedCard(item({ reason: "FINAL_REVIEW", filled: 2, proof: { proven: true } })).title).toBe("Ready to submit");
  });

  it("drops a note the sentence or title already holds, and keeps one that adds something", () => {
    const card = preparedCard(item({ filled: 4, needs: ["GPA"], notes: ["One question is waiting for you.", "Automatic submission is off"] }));
    expect(card.extras).toEqual(["Needs: GPA", "Automatic submission is off"]);
    expect(preparedCard(item({ notes: [SITE_BLOCKED_MESSAGE] })).extras).toEqual([]);
  });

  it("says a Workday form stopped part way has more pages", () => {
    const jobUrl = "https://acme.wd5.myworkdayjobs.com/en-US/careers/job/NC/Engineer_R1";
    const stopped = item({ filled: 9, needs: ["GPA"], jobUrl });
    expect(preparedCard(stopped).extras).toEqual(["Needs: GPA", MORE_PAGES]);
    expect(preparedCard({ ...stopped, reason: "FINAL_REVIEW", needs: [] }).extras).toEqual([]);
    expect(preparedCard({ ...stopped, jobUrl: "https://jobs.lever.co/acme/1" }).extras).toEqual(["Needs: GPA"]);
  });

  it("asks to check the email only when something was filled", () => {
    expect(preparedCard(item({ reason: "FINAL_REVIEW", filled: 5 })).checkEmail).toBe(true);
    expect(preparedCard(item({ reason: "FINAL_REVIEW", filled: 0 })).checkEmail).toBe(false);
    expect(preparedCard(item({ reason: "CAPTCHA", filled: 5 })).checkEmail).toBe(true);
  });
});
