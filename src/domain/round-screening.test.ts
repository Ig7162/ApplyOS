/** Saved screening answers that live forms did not get (clearance, citizenship, sponsorship, residence). */
import { describe, expect, it } from "vitest";
import { commonAnswersSchema, resumeDataSchema, type CommonAnswers } from "@/db/types";
import { buildCandidateAnswers, type CandidateAnswers } from "./candidate-answers";
import { mapField, type FieldDescriptor } from "./form-field-mapping";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Sam Lee", email: "sam@example.com", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
});
const answers = (common: Partial<CommonAnswers> = {}, clearance?: "none" | "secret"): CandidateAnswers => ({
  ...buildCandidateAnswers(resume, {}, commonAnswersSchema.parse(common)),
  ...(clearance ? { clearanceLevel: clearance } : {}),
});
const all = answers({ authorizedToWorkUS: true, usCitizen: true, needsSponsorshipNow: false, needsSponsorshipFuture: false }, "none");
const ask = (label: string, a = all, options = ["Yes", "No"], more: Partial<FieldDescriptor> = {}) =>
  mapField({ key: "k", label, kind: "radio", required: true, options, ...more }, a);
const value = (r: ReturnType<typeof mapField>) => (r.kind === "VALUE" ? r.value : null);

describe("clearance saved as none", () => {
  it("answers service-specific and decorated wordings", () => {
    expect(value(ask("Do you have an active DoD/DOW secret clearance?*"))).toBe("No");
    expect(value(ask("Active Security Clearance(s) (select all that apply)", all, ["None", "Secret"]))).toBe("None");
    expect(value(ask("Clearance Level", all, ["None", "Secret"]))).toBe("None");
    expect(value(ask("Please select your clearance level", all, ["None", "Secret"]))).toBe("None");
  });
  it("stays the user's when unset", () => {
    expect(value(ask("Do you have an active DoD/DOW secret clearance?", answers()))).toBeNull();
  });
});

describe("US citizenship asked by its title", () => {
  it("takes the saved answer, and is never guessed", () => {
    for (const label of ["U.S. Citizen?", "US Citizenship", "Are you a US Citizen?*"]) {
      expect(value(ask(label))).toBe("Yes");
      expect(value(ask(label, answers()))).toBeNull();
    }
  });
});

describe("authorized without sponsorship", () => {
  const without = "Are you legally authorized to work in the United States without the need for sponsorship?";
  const ever = "Are you authorized to work in the US without sponsorship now or in the future?";
  it("is Yes only with both saved, No when one says so", () => {
    expect(value(ask(without))).toBe("Yes");
    expect(value(ask(ever))).toBe("Yes");
    expect(value(ask(without, answers({ authorizedToWorkUS: true, needsSponsorshipNow: true })))).toBe("No");
    // A need only later: not answered "Yes"; left to the user.
    expect(value(ask(ever, answers({ authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: true })))).toBeNull();
  });
  it("is the user's when anything it needs is unset", () => {
    expect(value(ask(without, answers()))).toBeNull();
    expect(value(ask(without, answers({ authorizedToWorkUS: true })))).toBeNull();
    expect(value(ask(ever, answers({ authorizedToWorkUS: true, needsSponsorshipNow: false })))).toBeNull();
    expect(value(ask("Are you unable to work in the US without sponsorship?"))).toBeNull();
  });
});

describe("based in the US", () => {
  it("is Yes from a US residence and never No", () => {
    for (const label of ["Are you based in the U.S.?", "Do you currently reside in the United States?", "Are you located in the US?"]) expect(value(ask(label))).toBe("Yes");
    const abroad = { ...all, residenceState: "Ontario" };
    expect(value(ask("Are you based in the U.S.?", abroad))).toBeNull();
  });
});

describe("a bare Authorization heading", () => {
  const help = "Are you legally authorized to work in the United States?";
  it("stays the user's: help never answers an agreement title", () => {
    expect(value(ask("Authorization", all, ["Yes", "No"], { help }))).toBeNull();
  });
  it("grants nothing else", () => {
    expect(value(ask("Authorization", all, ["Yes", "No"], { help: "Do you authorize us to contact your employer?" }))).toBeNull();
    expect(value(ask("Authorization and Acknowledgement", all, ["Yes", "No"], { help }))).toBeNull();
    expect(value(ask("Authorization", all, ["Yes", "No"], { help: "By selecting Yes you certify this. Are you authorized to work in the US?" }))).toBeNull();
  });
});
