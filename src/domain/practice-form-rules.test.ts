import { describe, expect, it } from "vitest";
import type { CandidateAnswers } from "./candidate-answers";
import { yearsThreshold } from "./experience-answers";
import { mapField, ruleChoice, type FieldKind } from "./form-field-mapping";
import { areNeighbours } from "./regions";
import { choiceLimit, graduationIndex } from "./saved-answers";
import { classifyScreeningQuestion } from "./saved-screening";
import { textingAnswer } from "./texting";

/** Rules written for questions the practice forms ask (worker/automation/practice-forms), with what they must NOT answer. */

const NOW = new Date("2026-12-27T17:00:00Z");
const who = {
  fullName: "Ada Lovelace", city: "Wilmington", region: "NC", country: "US", residenceState: "North Carolina", usCitizen: true, authorizedToWorkInUS: true, requiresSponsorship: false, requiresSponsorshipFuture: false,
  willingToRelocate: true, inOfficeOk: "onsite_ok", autoAcknowledge: true, educationEnd: "2026-12", educationField: "Computer Science", degree: "BS",
} as unknown as CandidateAnswers;

function answer(label: string, kind: FieldKind = "radio", options: string[] | undefined = ["Yes", "No"], a: Partial<CandidateAnswers> = {}): string {
  const r = mapField({ key: "#q", label, kind, required: true, ...(options ? { options } : {}) }, { ...who, ...a }, null, NOW);
  return r.kind === "VALUE" ? String(r.value) : r.kind;
}
const typed = (label: string, a: Partial<CandidateAnswers> = {}) => answer(label, "text", undefined, a);

describe("where the candidate lives", () => {
  it.each([
    ["Do you live in Ottawa?", "No"], ["Do you currently live in India?", "No"], ["Do you live in North Carolina?", "Yes"], ["Are you based in Wilmington, NC?", "Yes"], ["Are you located in Wilmington, DE?", "No"],
  ])("%s %s", (label, want) => expect(answer(label)).toBe(want));

  it.each(["Do you live in New York City?", "Do you live in NYC?", "Do you live in Brooklyn?", "Do you live in the Bay Area?"])("leaves %s to someone in New York", (label) => {
    expect(answer(label, "radio", ["Yes", "No"], { city: "New York", region: "NY", residenceState: "New York" })).toBe("NEEDS_HUMAN");
  });

  it("answers 'where are you located' in words", () => {
    expect(typed("Where are you currently located?")).toBe("Wilmington, NC");
  });

  const near = (place: string) => `Do you currently reside within commuting distance of our Headquarters in ${place}?`;
  it("says No to commuting distance only when the place is far away", () => {
    expect(answer(near("Chicago, IL"))).toBe("No");
    expect(answer(near("Richmond, VA"))).toBe("NEEDS_HUMAN");
    expect(answer(near("Raleigh, NC"))).toBe("NEEDS_HUMAN");
    expect(answer(near("the Loop"))).toBe("NEEDS_HUMAN");
  });

  it("never answers a question left to the user from the wording of its options", () => {
    const field = (label: string) => ({ key: "#q", label, kind: "combobox" as const, required: true });
    expect(ruleChoice(field(near("Raleigh, NC")), who, NOW)).toBeNull();
    expect(ruleChoice(field("Can you currently commute to our office in Austin, TX?"), who, NOW)).toBeNull();
    expect(ruleChoice(field("Are you willing to relocate?"), { ...who, unlinked: new Set(["are you willing to relocate"]) }, NOW)).toBeNull();
  });

  it("knows which states touch", () => {
    expect([areNeighbours("NC", "VA"), areNeighbours("VA", "NC"), areNeighbours("NC", "IL")]).toEqual([true, true, false]);
  });
});

describe("a job abroad", () => {
  const abroad = { jobOutsideUS: true };
  it("is not answered from what is saved about the United States", () => {
    expect(answer("Will you now or in the future require visa sponsorship?", "radio", ["Yes", "No"], abroad)).toBe("NEEDS_HUMAN");
    expect(answer("Are you willing to relocate?", "radio", ["Yes", "No"], abroad)).toBe("NEEDS_HUMAN");
    expect(answer("Are you legally authorized to work in the country of this job?", "radio", ["Yes", "No"], abroad)).toBe("NEEDS_HUMAN");
  });
  it("still answers when the United States is named", () => {
    expect(answer("Will you now or in the future require sponsorship to work in the United States?", "radio", ["Yes", "No"], abroad)).toBe("No");
  });
});

describe("citizenship, visas and sponsorship", () => {
  const reason = "This position may require a U.S. security clearance, for which the U.S. Government requires citizenship. Are you currently a U.S. Citizen?";
  it("reads the citizenship question after its reason", () => {
    expect(answer(reason)).toBe("Yes");
    expect(classifyScreeningQuestion(reason)).toEqual({ topic: "usCitizen", combined: false });
    expect(answer("This role needs a clearance. Do you hold an active clearance?")).toBe("NEEDS_HUMAN");
  });
  it("writes a status in words and never a yes or a no", () => {
    expect(typed("What is your current visa status?")).toBe("U.S. Citizen");
    expect(typed("What is your current visa status?", { usCitizen: undefined })).toBe("NEEDS_HUMAN");
  });
  const sentences = ["I require sponsorship to work in the US at this time", "I do not and will not require sponsorship at any point in the future", "I do not require sponsorship right now, but will at some point in the future"];
  it("picks the sentence that says never, only for someone who never will", () => {
    const label = "Do you now or will you ever require sponsorship for a work visa?";
    expect(answer(label, "select", sentences)).toBe(sentences[1]);
    expect(answer(label, "select", sentences, { requiresSponsorshipFuture: true })).toBe("NEEDS_HUMAN");
  });
  it("needs both halves for authorized without sponsorship", () => {
    const label = "Are you authorized to work in the United States without sponsorship?";
    expect(answer(label)).toBe("Yes");
    expect(answer(label, "radio", ["Yes", "No"], { requiresSponsorship: true })).toBe("No");
    expect(answer(label, "radio", ["Yes", "No"], { requiresSponsorshipFuture: undefined })).toBe("NEEDS_HUMAN");
  });
});

describe("graduation", () => {
  const recent = (fields: string) => `Are you a recent graduate in ${fields}, or related fields, or will you graduate by December 31, 2026?`;
  it("compares the saved month with the date asked", () => {
    expect(answer(recent("Computer Science, Mathematics"))).toBe("Yes");
    expect(answer(recent("Biology"))).toBe("NEEDS_HUMAN");
    expect(answer(recent("Computer Science"), "radio", ["Yes", "No"], { educationEnd: "2027-05" })).toBe("NEEDS_HUMAN");
    expect(answer("Will you graduate by June 2027?")).toBe("Yes");
    expect(answer("Will you graduate by June 2026?")).toBe("No");
    expect(answer("Will you graduate before December 2026?")).toBe("NEEDS_HUMAN");
  });
  it("finds the range the month lies in", () => {
    expect(graduationIndex(["Before September 2026", "September to December 2026", "January to March 2027"], "December 2026")).toBe(1);
    expect(graduationIndex(["Winter 2026", "Winter 2027"], "December 2026")).toBeNull();
    expect(graduationIndex(["Winter 2026 (December 2026)", "Summer 2027 (May/June 2027)"], "December 2026")).toBe(0);
    expect(graduationIndex(["2024", "2025"], "December 2026")).toBeNull();
  });
});

describe("limits, thresholds and texts", () => {
  it("reads how many may be chosen", () => {
    expect([choiceLimit("Select up to 3 preferences"), choiceLimit("Select 1-3 from below"), choiceLimit("Choose two"), choiceLimit("Check all that apply")]).toEqual([3, 3, 2, Number.POSITIVE_INFINITY]);
  });
  it("counts years only when internships are ruled out by the question", () => {
    expect(yearsThreshold("Do you have over 2 years of industry work experience (non-internship experience)?")).toEqual({ years: 2, over: true });
    expect(yearsThreshold("Do you have at least 2 years of professional experience?")).toBeNull();
  });
  it("ignores what a No to texts leads to, not what a Yes allows", () => {
    const label = "Would you like to receive text messages about your application? If you select no, we will only contact you by telephone.";
    expect(textingAnswer(label, true, ["Yes", "No"])).toBe(true);
    expect(textingAnswer(label, false, ["Yes", "No"])).toBe(false);
  });
});

describe("an in-person notice", () => {
  const notice = "I understand this is an in-person role in Philadelphia, PA.";
  it("is confirmed only with everything saved that it says", () => {
    expect(answer(notice)).toBe("Yes");
    for (const a of [{ autoAcknowledge: undefined }, { inOfficeOk: undefined }, { willingToRelocate: false }, { jobOutsideUS: true }] as Array<Partial<CandidateAnswers>>) {
      expect(answer(notice, "radio", ["Yes", "No"], a)).toBe("NEEDS_HUMAN");
    }
  });
  it("is the user's when it says more", () => {
    expect(answer("I understand this is an in-person role in Philadelphia, PA and agree to at-will employment.")).toBe("NEEDS_HUMAN");
  });
});

describe("open questions", () => {
  it("never get a yes or a no typed in", () => {
    expect(typed("Hybrid work: what days can you work from our office?")).toBe("NEEDS_HUMAN");
    expect(typed("Degree and major")).toMatch(/^Bachelor.* in Computer Science$/);
  });
});
