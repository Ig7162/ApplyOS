import { describe, expect, it } from "vitest";
import { urgencyPriority } from "./closing-soon";
import { runPriority } from "./fast-lane";
import { companyHistories, estimateSpeed, movesFastTag, type OutcomeSample } from "./fast-loop";
import { dateProblem, expediteMessage, namesOfferCompany, stageProblem } from "./outcomes";

const submittedAt = new Date("2026-12-01T12:00:00Z");
const sample = (applicationId: string, stage: OutcomeSample["stage"], days: number, company = "Acme Inc"): OutcomeSample => ({
  applicationId, company, submittedAt, stage, at: new Date(submittedAt.getTime() + days * 86_400_000),
});

describe("speed estimator", () => {
  it("takes medians of the user's own first replies and offers per company", () => {
    const h = companyHistories([sample("a", "REPLIED", 2), sample("a", "OFFER", 20), sample("b", "INTERVIEW", 6, "Acme"), sample("c", "REJECTED", 1, "Other")]);
    expect(h.get("acme")).toEqual({ medianDaysToReply: 4, medianDaysToOffer: 20 });
    expect(h.has("other")).toBe(false);
    expect(estimateSpeed(h.get("acme"), null)).toMatchObject({ speed: "fast", basis: "your history" });
  });
  it("lets history beat the startup guess", () => {
    expect(estimateSpeed({ medianDaysToReply: 40 }, { teamSize: 5 })).toMatchObject({ speed: "slow", basis: "your history" });
    expect(estimateSpeed({ medianDaysToReply: 10 }, null).speed).toBe("typical");
  });
  it("guesses fast for a small team, and says it is a guess", () => {
    const guess = estimateSpeed(undefined, { teamSize: 12 });
    expect(guess).toEqual({ speed: "fast", basis: "small team" });
    expect(movesFastTag(guess)?.title).toMatch(/guess/i);
    expect(estimateSpeed(undefined, { teamSize: null }).basis).toBe("small team");
  });
  it("is unknown otherwise", () => {
    expect(estimateSpeed(undefined, null)).toEqual({ speed: "unknown", basis: "none" });
    expect(estimateSpeed(undefined, { teamSize: 900 }).speed).toBe("unknown");
    expect(movesFastTag(estimateSpeed(undefined, null))).toBeNull();
  });
});

describe("ordering boost", () => {
  it("moves at most one step and never reaches the fast lane", () => {
    for (const urgency of [null, 0, 30, 50, 90, 100]) {
      const gain = urgencyPriority(urgency) - urgencyPriority(urgency, true);
      expect(gain === 0 || gain === 1).toBe(true);
      expect(runPriority(false, urgency, true)).toBeGreaterThan(runPriority(true));
    }
    expect(urgencyPriority(100, true)).toBe(2);
    expect(urgencyPriority(null, true)).toBe(5);
  });
});

describe("outcome rules", () => {
  it("keeps stages in a sensible order", () => {
    expect(stageProblem(["REPLIED"], "OFFER")).toBeNull();
    expect(stageProblem(["OFFER"], "REPLIED")).toMatch(/Offer/);
    expect(stageProblem(["REJECTED"], "INTERVIEW")).toMatch(/Rejected/);
    expect(stageProblem(["OFFER"], "WITHDRAWN")).toBeNull();
    expect(stageProblem(["OFFER"], "OFFER")).toBeNull();
  });
  it("validates the offer deadline", () => {
    const check = (offerDeadline: string, stage: "OFFER" | "REPLIED" = "OFFER") => dateProblem({ stage, offerDeadline }, "2026-12-01", "2026-12-24");
    expect(check("2027-01-05")).toBeNull();
    expect(check("2026-12-23")).toMatch(/passed/);
    expect(check("2028-06-01")).toMatch(/year/);
    expect(check("2027-01-05", "REPLIED")).toMatch(/offer/);
  });
});

describe("speed-up note", () => {
  const base = { recruiterName: "Sam Lee", company: "Beta", role: "Software Engineer 2027", fullName: "T Person" };
  it("has no numbers of its own and fits LinkedIn", () => {
    const note = expediteMessage({ ...base, channel: "LINKEDIN" });
    expect(note.message).not.toMatch(/\d/);
    expect(note.message).toContain("offer with a decision deadline");
    expect(expediteMessage({ ...base, channel: "LINKEDIN", role: "Engineer ".repeat(30) }).message.length).toBeLessThanOrEqual(300);
  });
  it("spots the offer company however it is spelled", () => {
    expect(namesOfferCompany("Engineer, OpenAI tools", ["Open AI, Inc."])).toBe(true);
    expect(namesOfferCompany(expediteMessage({ ...base, channel: "EMAIL" }).message, ["Acme"])).toBe(false);
  });
});
