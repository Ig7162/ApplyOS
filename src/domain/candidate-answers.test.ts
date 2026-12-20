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
