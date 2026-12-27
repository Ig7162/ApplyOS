import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { buildCandidateAnswers, parseUsWorkAuthorization } from "./candidate-answers";

const resume = (over: Partial<ResumeData["basics"]> = {}, rest: Partial<ResumeData> = {}): ResumeData => ({
  schemaVersion: 1,
  basics: { fullName: "Ada Byron Lovelace", email: "ada@example.com", phone: " 555 ", location: { city: "Wilmington", region: "NC", country: "US" }, links: [], ...over },
  work: [], education: [], skills: [], certifications: [], projects: [], ...rest,
});

describe("buildCandidateAnswers", () => {
  it("splits the name and trims values", () => {
    const a = buildCandidateAnswers(resume(), {});
    expect(a).toMatchObject({ firstName: "Ada", lastName: "Byron Lovelace", fullName: "Ada Byron Lovelace", phone: "555", city: "Wilmington" });
    expect(buildCandidateAnswers(resume({ fullName: "Cher" }), {}).lastName).toBeUndefined();
  });

  it("finds links by host, then label, and ignores non-http URLs", () => {
    const a = buildCandidateAnswers(
      resume({ links: [{ label: "Me", url: "https://www.linkedin.com/in/ada" }, { label: "Code", url: "https://github.com/ada" }, { label: "Portfolio", url: "https://ada.dev" }] }),
      {},
    );
    expect(a).toMatchObject({ linkedinUrl: "https://www.linkedin.com/in/ada", githubUrl: "https://github.com/ada", portfolioUrl: "https://ada.dev", websiteUrl: "https://ada.dev" });
    expect(buildCandidateAnswers(resume({ links: [{ label: "LinkedIn", url: "javascript:alert(1)" }] }), {}).linkedinUrl).toBeUndefined();
  });

  it("uses the open-ended (current) job and the latest school", () => {
    const a = buildCandidateAnswers(
      resume({}, {
        work: [
          { company: "Old", title: "Dev", startDate: "2020-01", endDate: "2021-01", highlights: [] },
          { company: "Now", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] },
        ],
        education: [{ institution: "UNCW", degree: "BS", endDate: "2026-12" }, { institution: "HS", endDate: "2022-05" }],
      }),
      {},
    );
    expect(a).toMatchObject({ currentCompany: "Now", currentTitle: "Intern", school: "UNCW", degree: "BS" });
  });

  it("takes school, field and dates from the most recent education entry", () => {
    const a = buildCandidateAnswers(
      resume({}, { education: [{ institution: "Old", field: "Art", startDate: "2015-08", endDate: "2019-05" }, { institution: "UNCW", degree: "BS", field: "Computer Science", startDate: "2023-08", endDate: "2026-12" }] }),
      {},
    );
    expect(a).toMatchObject({ school: "UNCW", educationField: "Computer Science", educationStart: "2023-08", educationEnd: "2026-12" });
    expect(buildCandidateAnswers(resume(), {})).toMatchObject({ educationField: undefined, educationEnd: undefined });
  });

  it("carries preferences through and derives US work authorization only when unambiguous", () => {
    const a = buildCandidateAnswers(resume(), {
      workAuthorization: "US citizen", requiresSponsorship: false, willingToRelocate: true, earliestStartDate: "2027-01-04", salaryExpectation: { min: 70000, currency: "USD" },
    });
    expect(a).toMatchObject({ authorizedToWorkInUS: true, requiresSponsorship: false, willingToRelocate: true, earliestStartDate: "2027-01-04", salaryMin: 70000 });
    expect(buildCandidateAnswers(resume(), {})).toMatchObject({ authorizedToWorkInUS: undefined, requiresSponsorship: undefined, salaryMin: undefined });
  });

  it("parseUsWorkAuthorization", () => {
    expect(parseUsWorkAuthorization("US_CITIZEN")).toBe(true);
    expect(parseUsWorkAuthorization("Permanent resident (green card)")).toBe(true);
    expect(parseUsWorkAuthorization("Not authorized, needs visa")).toBe(false);
    expect(parseUsWorkAuthorization("F-1 OPT")).toBeUndefined();
    expect(parseUsWorkAuthorization(undefined)).toBeUndefined();
  });
});

describe("buildCandidateAnswers with common answers", () => {
  const resume = { schemaVersion: 1 as const, basics: { fullName: "Ada L", email: "a@x.test", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] };
  it("saved answers win over preferences; null leaves them alone", () => {
    const a = buildCandidateAnswers(resume, { requiresSponsorship: true, workAuthorization: "US citizen" }, {
      authorizedToWorkUS: null, needsSponsorshipNow: false, needsSponsorshipFuture: true, residenceState: "Ohio", referralSource: null, pronouns: "she/her", previouslyEmployedAtEmployer: null, inOfficeOk: null, is18OrOlder: null, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [], openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null, referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: false, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
    });
    expect(a).toMatchObject({ requiresSponsorship: false, requiresSponsorshipFuture: true, authorizedToWorkInUS: true, residenceState: "Ohio", pronouns: "she/her" });
    expect(a.referralSource).toBeUndefined();
  });
});
