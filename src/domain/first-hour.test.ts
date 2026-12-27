import { describe, expect, it } from "vitest";
import { firstHourSettingsSchema, firstHourSkip, saysUsCitizen, type FirstHourCandidate } from "./first-hour";
import { firstHourMessage } from "./push-messages";

const now = new Date("2026-12-23T12:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000);
const base: FirstHourCandidate = {
  status: "NEW", url: "https://jobs.lever.co/acme/1", fit: 85, freshness: { at: ago(60), fromAts: true },
  closed: false, noSponsorship: false, usCitizenOnly: false,
};
const user = { needsSponsorship: false, usCitizen: false };
const skip = (over: Partial<FirstHourCandidate>, u = user) => firstHourSkip({ ...base, ...over }, { minFit: 85 }, u, now);

describe("firstHourSkip", () => {
  it("takes a new job at the threshold, posted within the hour", () => {
    expect(skip({})).toBeNull();
  });

  it("applies freshness, threshold, state and site", () => {
    expect(skip({ freshness: { at: ago(61), fromAts: true } })).toBe("not_fresh");
    expect(skip({ freshness: { at: ago(1), fromAts: false } })).toBe("not_fresh");
    expect(skip({ fit: 84 })).toBe("below_fit");
    expect(skip({ status: "SAVED" })).toBe("not_new");
    expect(skip({ closed: true })).toBe("closed");
    expect(skip({ url: "https://www.linkedin.com/jobs/view/1" })).toBe("blocked_site");
    expect(skip({ url: "https://www.indeed.com/viewjob?jk=1" })).toBe("blocked_site");
  });

  it("respects sponsorship and citizenship", () => {
    expect(skip({ noSponsorship: true })).toBeNull();
    expect(skip({ noSponsorship: true }, { ...user, needsSponsorship: true })).toBe("no_sponsorship");
    expect(skip({ usCitizenOnly: true })).toBe("citizens_only");
    expect(skip({ usCitizenOnly: true }, { ...user, usCitizen: true })).toBeNull();
  });

  it("reads citizenship only when it is plainly stated", () => {
    for (const yes of ["US Citizen", "U.S. citizen", "us_citizen", "Citizen of the United States", "American citizen"]) {
      expect(saysUsCitizen(yes), yes).toBe(true);
    }
    for (const no of [undefined, "", "Citizen", "Authorized to work in the US", "Not a US citizen", "Non-US citizen", "Canadian citizen", "Eligible for US citizenship", "US permanent resident"]) {
      expect(saysUsCitizen(no), String(no)).toBe(false);
    }
  });

  it("bounds the settings", () => {
    expect(firstHourSettingsSchema.safeParse({ enabled: true, minFit: "60", maxPerDay: "20" }).success).toBe(true);
    for (const bad of [{ minFit: 59, maxPerDay: 5 }, { minFit: 101, maxPerDay: 5 }, { minFit: 85, maxPerDay: 0 }, { minFit: 85, maxPerDay: 21 }]) {
      expect(firstHourSettingsSchema.safeParse({ enabled: true, ...bad }).success).toBe(false);
    }
  });

  it("pushes only the company and role", () => {
    const app = { applicationId: "a1", company: "Acme", role: "Engineer" };
    expect(firstHourMessage(app, true)).toEqual({ title: "ApplyOS", body: "New: Acme — Engineer, applying now", url: "/applications/a1/live", urgent: true });
    expect(firstHourMessage(app, false)).not.toHaveProperty("urgent");
  });
});
