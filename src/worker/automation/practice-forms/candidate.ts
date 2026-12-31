import { commonAnswersSchema, resumeDataSchema, setupFactsSchema, setupPrivateSchema, type ResumeData } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "@/domain/candidate-answers";
import type { EeoAnswers } from "@/domain/eeo-mapping";

/** A made-up new graduate who has filled in every saved answer. Nobody real; never put a real person's details here. */
export const RESUME: ResumeData = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: {
    fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188",
    location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" },
    links: [
      { label: "LinkedIn", url: "https://www.linkedin.com/in/zelda-quimby" },
      { label: "GitHub", url: "https://github.com/zelda-quimby" },
      { label: "Portfolio", url: "https://zelda-quimby.example.test" },
    ],
  },
  work: [{ company: "Harbor Labs", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: ["Built the test suite"] }],
  education: [{ institution: "University of North Carolina Wilmington", degree: "BS", field: "Computer Science", startDate: "2022-08", endDate: "2026-12", gpa: "3.6" }],
});

const GRANTED = { on: true, at: "2026-12-01T00:00:00.000Z" };

export const ANSWERS: CandidateAnswers = buildCandidateAnswers(
  RESUME,
  { workAuthorization: "US citizen", requiresSponsorship: false, willingToRelocate: true, remotePreference: "ANY", salaryExpectation: { min: 90_000, currency: "USD" }, earliestStartDate: "2027-01-11" },
  commonAnswersSchema.parse({
    authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false, residenceState: "North Carolina", referralSource: "LinkedIn", pronouns: "they/them",
    previouslyEmployedAtEmployer: false, inOfficeOk: "onsite_ok", languages: ["English"], is18OrOlder: true, preferredCodingLanguage: "Python", offerDeadline: { hasDeadline: false },
    locationPreferences: ["New York", "San Francisco", "Raleigh"], openToAnyLocation: true, engineeringInterests: ["Backend", "Full-stack"], governmentOfficial: false,
    relativeOfGovernmentOfficial: false, conflictOfInterest: false, referredBySeniorLeader: false, autoAcknowledge: true, usCitizen: true, citizenshipCountries: ["United States"],
    noOutsideApplications: true, futureOpportunities: true,
  }),
  {
    facts: setupFactsSchema.parse({ textsOk: true, referralSecondChoice: "Job board", workedForGovernment: false, currentlyEmployed: true, currentlyEnrolled: true }),
    private: setupPrivateSchema.parse({ clearanceLevel: "none" }),
    grants: { terms: GRANTED, accuracy: GRANTED },
  },
);

export const EEO: EeoAnswers = {
  gender: "Female", raceEthnicity: ["White"], hispanicLatino: false, veteranStatus: "I am not a protected veteran", disabilityStatus: "No, I do not have a disability",
};

/** The day the forms are scored on, so a score never changes because time passed. */
export const TODAY = "2026-12-27T17:00:00Z";
