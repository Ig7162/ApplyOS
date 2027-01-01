import { describe, expect, it } from "vitest";
import { applicationPreferencesSchema, commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { canApplyByHand, myDetails } from "./my-details";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: {
    fullName: "Sam Lee", email: "sam@example.com", phone: "555-111-2222",
    location: { city: "Cary", region: "NC", country: "US", postalCode: "27511" },
    links: [{ label: "GitHub", url: "https://github.com/samlee" }],
  },
});

describe("myDetails", () => {
  it("lists contact details, links and saved answers, each ready to copy", () => {
    const rows = myDetails(resume, applicationPreferencesSchema.parse({ earliestStartDate: "2027-01-04", salaryExpectation: { min: 80000, currency: "USD" }, willingToRelocate: true }), commonAnswersSchema.parse({ authorizedToWorkUS: true, needsSponsorshipNow: false }));
    expect(Object.fromEntries(rows.map((r) => [r.label, r.value]))).toEqual({
      "Name": "Sam Lee", "Email": "sam@example.com", "Phone": "555-111-2222", "Location": "Cary, NC", "GitHub": "https://github.com/samlee",
      "Authorized to work in the US": "Yes", "Needs sponsorship now": "No", "Earliest start date": "January 4, 2027",
      "Salary expectation": "$80,000", "Willing to relocate": "Yes",
    });
  });

  it("never carries private screening answers, an address or an ID", () => {
    const common = commonAnswersSchema.parse({ usCitizen: true, citizenshipCountries: [], heldH1B: false, nonCompete: false, governmentOfficial: false });
    const labels = myDetails(resume, {}, common).map((r) => r.label);
    expect(labels).toEqual(["Name", "Email", "Phone", "Location", "GitHub"]);
  });
});

describe("canApplyByHand", () => {
  const base = { status: "FAILED", failureCode: null, reason: null, ending: null, notReady: false, sent: false };

  it("covers what ApplyOS cannot fill or sign in to", () => {
    expect(canApplyByHand(base)).toBe(true);
    expect(canApplyByHand({ ...base, failureCode: "PREPARED", ending: "CANT" })).toBe(true);
    expect(canApplyByHand({ ...base, failureCode: "PREPARED", ending: "SIGN_IN" })).toBe(true);
    expect(canApplyByHand({ ...base, status: "AWAITING_HUMAN", reason: "LOGIN_REQUIRED" })).toBe(true);
    expect(canApplyByHand({ ...base, status: "QUEUED", notReady: true })).toBe(true);
  });

  it("stays away where applying by hand could send it twice, or there is nothing to apply to", () => {
    expect(canApplyByHand({ ...base, status: "SUBMITTED" })).toBe(false);
    for (const failureCode of ["SUBMIT_UNKNOWN", "CANCELLED", "POSTING_CLOSED"]) expect(canApplyByHand({ ...base, failureCode })).toBe(false);
    expect(canApplyByHand({ ...base, failureCode: "PREPARED", ending: "CANT", sent: true })).toBe(false);
    expect(canApplyByHand({ ...base, failureCode: "PREPARED", ending: "READY" })).toBe(false);
    expect(canApplyByHand({ ...base, status: "RUNNING" })).toBe(false);
  });
});
