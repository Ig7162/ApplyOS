import { describe, expect, it } from "vitest";
import { collectIndexed, parseProfileForm, parseSkills, resolveEeo } from "./profile-form";

function form(entries: Record<string, string | string[]>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) for (const x of Array.isArray(v) ? v : [v]) fd.append(k, x);
  return fd;
}
const base = { fullName: "Ada Lovelace", email: "ada@example.com", country: "US" };

describe("collectIndexed", () => {
  it("orders by index and drops blank rows", () => {
    const rows = collectIndexed(form({ "work.2.company": "B", "work.0.company": "A", "work.1.company": "  ", "x.0.a": "no" }), "work");
    expect(rows).toEqual([{ company: "A" }, { company: "B" }]);
  });
  it("ignores indexes beyond the row cap", () => {
    expect(collectIndexed(form({ "work.999.company": "Z", "work.5.company": "Y" }), "work")).toEqual([{ company: "Y" }]);
  });
});

describe("parseSkills", () => {
  it("splits categories and keywords", () => {
    expect(parseSkills("Languages: TypeScript, Go\n\nSQL")).toEqual([
      { name: "Languages", keywords: ["TypeScript", "Go"] },
      { name: "SQL", keywords: [] },
    ]);
  });
});

describe("parseProfileForm", () => {
  it("parses a minimal valid profile", () => {
    const r = parseProfileForm(form(base));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.resumeData.basics.fullName).toBe("Ada Lovelace");
      expect(r.value.preferences).toEqual({});
      expect(r.value.eeo.consent).toBe(false);
    }
  });

  it("parses work, education, links and preferences", () => {
    const r = parseProfileForm(
      form({
        ...base,
        "link.0.label": "GitHub",
        "link.0.url": "https://github.com/ada",
        "work.0.company": "Analytical Engines",
        "work.0.title": "Engineer",
        "work.0.startDate": "2020-01",
        "work.0.endDate": "",
        "work.0.highlights": "Built a thing\nShipped it",
        "edu.0.institution": "UoL",
        requiresSponsorship: "no",
        remotePreference: "HYBRID",
        salaryMin: "150000",
        salaryCurrency: "usd",
      }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.resumeData.work[0]).toMatchObject({ endDate: null, highlights: ["Built a thing", "Shipped it"] });
      expect(r.value.preferences).toMatchObject({
        requiresSponsorship: false,
        remotePreference: "HYBRID",
        salaryExpectation: { min: 150000, currency: "USD" },
      });
    }
  });

  it("reports field errors for bad input", () => {
    const r = parseProfileForm(form({ fullName: "", email: "nope", country: "", "work.0.company": "X", "work.0.title": "Y", "work.0.startDate": "2020" }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(Object.keys(r.fieldErrors)).toEqual(
        expect.arrayContaining(["basics.fullName", "basics.email", "basics.location.country", "work.0.startDate"]),
      );
    }
  });

  it("rejects an invalid link URL and a negative notice period", () => {
    const r = parseProfileForm(form({ ...base, "link.0.label": "x", "link.0.url": "javascript:alert(1)", noticePeriodDays: "-3" }));
    expect(r.ok).toBe(false);
  });

  it("forces DECLINE for every EEO answer when consent is not given, even if values are posted", () => {
    const r = parseProfileForm(form({ ...base, eeoGender: "Female", eeoRace: ["Asian"], eeoVeteran: "Yes" }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.eeo.values).toEqual({
        gender: "DECLINE",
        raceEthnicity: "DECLINE",
        hispanicLatino: "DECLINE",
        veteranStatus: "DECLINE",
        disabilityStatus: "DECLINE",
      });
    }
  });

  it("keeps EEO answers when consent is given, defaulting blanks to DECLINE", () => {
    const r = parseProfileForm(form({ ...base, eeoConsent: "on", eeoGender: "Female", eeoRace: ["Asian", "White"], eeoHispanic: "no" }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.eeo.values).toMatchObject({
        gender: "Female",
        raceEthnicity: ["Asian", "White"],
        hispanicLatino: false,
        veteranStatus: "DECLINE",
      });
    }
  });
});

describe("resolveEeo", () => {
  const now = new Date("2026-12-18T12:00:00.000Z");
  const choice = (consent: boolean) => ({
    consent,
    values: { gender: "Female", raceEthnicity: "DECLINE" as const, hispanicLatino: "DECLINE" as const, veteranStatus: "DECLINE", disabilityStatus: "DECLINE" },
  });
  it("stamps consent time on first consent", () => {
    expect(resolveEeo(choice(true), null, now).consentedAt).toBe(now.toISOString());
  });
  it("keeps the original consent time on later saves", () => {
    expect(resolveEeo(choice(true), { consentedAt: "2026-01-01T00:00:00.000Z" }, now).consentedAt).toBe("2026-01-01T00:00:00.000Z");
  });
  it("withdrawing consent clears the time and resets every answer to DECLINE", () => {
    const r = resolveEeo(choice(false), { consentedAt: "2026-01-01T00:00:00.000Z" }, now);
    expect(r).toMatchObject({ consentedAt: null, gender: "DECLINE", raceEthnicity: "DECLINE" });
  });
});

describe("parseProfileForm: common application answers", () => {
  it("defaults every common answer to null (not set)", () => {
    const r = parseProfileForm(form(base));
    expect(r.ok && r.value.commonAnswers).toEqual({
      authorizedToWorkUS: null, needsSponsorshipNow: null, needsSponsorshipFuture: null,
      residenceState: null, referralSource: null, pronouns: null, previouslyEmployedAtEmployer: null, inOfficeOk: null, is18OrOlder: null, preferredCodingLanguage: null, languages: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null, referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: false, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
      offerDeadline: null, locationPreferences: [], openToAnyLocation: false, engineeringInterests: [],
    });
  });

  it("parses selects and normalizes the state to its full name", () => {
    const r = parseProfileForm(form({
      ...base, authorizedToWorkUS: "yes", needsSponsorshipNow: "no", needsSponsorshipFuture: "yes",
      residenceState: " nc ", referralSource: "LinkedIn", pronouns: "he/him", previouslyEmployedAtEmployer: "no",
    }));
    expect(r.ok && r.value.commonAnswers).toEqual({
      authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: true,
      residenceState: "North Carolina", referralSource: "LinkedIn", pronouns: "he/him", previouslyEmployedAtEmployer: false, inOfficeOk: null, is18OrOlder: null, preferredCodingLanguage: null, languages: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null, referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: false, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
      offerDeadline: null, locationPreferences: [], openToAnyLocation: false, engineeringInterests: [],
    });
  });

  it("rejects an unknown state, a bad select value and over-long pronouns", () => {
    const state = parseProfileForm(form({ ...base, residenceState: "Atlantis" }));
    expect(!state.ok && state.fieldErrors["common.residenceState"]).toBeTruthy();
    const prev = parseProfileForm(form({ ...base, previouslyEmployedAtEmployer: "maybe" }));
    expect(!prev.ok && prev.fieldErrors["common.previouslyEmployedAtEmployer"]).toBeTruthy();
    const bad = parseProfileForm(form({ ...base, needsSponsorshipNow: "maybe" }));
    expect(!bad.ok && bad.fieldErrors["common.needsSponsorshipNow"]).toBeTruthy();
    const long = parseProfileForm(form({ ...base, pronouns: "x".repeat(41) }));
    expect(!long.ok && long.fieldErrors["common.pronouns"]).toBeTruthy();
  });
});

describe("parseProfileForm: ranked preferences and offer deadline", () => {
  it("keeps the order and builds the deadline", () => {
    const r = parseProfileForm(form({
      ...base, locationPreferences: "New York, Seattle, Remote", openToAnyLocation: "on", engineeringInterests: "Full-stack, Backend",
      offerDeadline: "yes", offerDeadlineDate: "2027-02-01", offerDeadlineNote: "One offer",
    }));
    expect(r.ok && r.value.commonAnswers).toMatchObject({
      locationPreferences: ["New York", "Seattle", "Remote"], openToAnyLocation: true, engineeringInterests: ["Full-stack", "Backend"],
      offerDeadline: { hasDeadline: true, date: "2027-02-01", note: "One offer" },
    });
  });
  it("drops the date and note when there is no deadline, and rejects too many locations", () => {
    const no = parseProfileForm(form({ ...base, offerDeadline: "no", offerDeadlineDate: "2027-02-01" }));
    expect(no.ok && no.value.commonAnswers.offerDeadline).toEqual({ hasDeadline: false });
    const many = parseProfileForm(form({ ...base, locationPreferences: "a, b, c, d, e, f" }));
    expect(!many.ok && many.fieldErrors["common.locationPreferences"]).toBeTruthy();
  });
});
