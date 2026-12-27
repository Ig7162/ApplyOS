import { describe, expect, it } from "vitest";
import { resumeDataSchema, setupFactsSchema } from "@/db/types";
import { aiBlockReason } from "./ai-answer";
import { buildCandidateAnswers, type CandidateAnswers } from "./candidate-answers";
import { followUpAt, followUpCondition, followUpGate } from "./follow-up";
import { reportEntry } from "./fill-report";
import { isCommuteElsewhere, mapField, type FieldKind } from "./form-field-mapping";
import { inlineFix } from "./inline-fix";
import { isPrivateScreeningLabel } from "./saved-screening";
import { chooseSavedOption } from "./saved-choice";

const resume = resumeDataSchema.parse({ schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] }, work: [], education: [] });
const base: CandidateAnswers = { ...buildCandidateAnswers(resume, {}), setup: setupFactsSchema.parse({}) };
const citizen: CandidateAnswers = { ...base, usCitizen: true, authorizedToWorkInUS: true, clearanceLevel: "none" };
const map = (label: string, a: CandidateAnswers, kind: FieldKind = "radio", options?: string[]) =>
  mapField({ key: "k", label, kind, required: true, ...(options ? { options } : {}) }, a);
const YN = ["Yes", "No"];

describe("no clearance", () => {
  const HELD = [
    "Do you currently hold an active security clearance? If yes, please provide details.*",
    "Do you have an active DoD TS/SCI with polygraph level clearance?*",
    "Do you hold a current security clearance of any level?",
  ];

  it("answers No by rule", () => {
    for (const label of HELD) {
      expect(map(label, citizen, "radio", YN), label).toMatchObject({ kind: "VALUE", value: "No" });
      expect(map(label, citizen, "text"), label).toMatchObject({ kind: "VALUE", value: "No" });
      expect(aiBlockReason({ label, kind: "radio" }, { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true }), label).not.toBeNull();
      expect(isPrivateScreeningLabel(label)).toBe(true);
    }
    expect(map("Security Clearance Type*", citizen, "select", ["Secret", "Top Secret", "No clearance"])).toMatchObject({ kind: "VALUE", value: "No clearance" });
    expect(map("Security Clearance Type*", citizen, "select", ["None", "Secret"])).toMatchObject({ kind: "VALUE", value: "None" });
  });

  it("leaves obtaining, citizenship and real clearances as they were", () => {
    for (const label of ["Are you able to obtain an active security clearance?", "Are you eligible for a security clearance?", "Are you a U.S. citizen with an active security clearance?", "Are you willing to obtain a clearance?"]) {
      expect(map(label, citizen, "radio", YN).kind, label).toBe("NEEDS_HUMAN");
    }
    expect(map(HELD[1]!, { ...citizen, clearanceLevel: "secret" }, "radio", YN).kind).toBe("NEEDS_HUMAN");
    expect(map(HELD[0]!, base, "radio", YN).kind).toBe("NEEDS_HUMAN");
  });
});

describe("work authorization status", () => {
  const LABEL = "What is your current work authorization status in the United States?*";
  const OPTIONS = ["U.S. Citizen or U.S. Permanent Resident (Green Card Holder)", "H-1B visa holder", "F-1 student (OPT)", "I will require sponsorship"];

  it("is the citizen's one option, else the user's, never the model's", () => {
    expect(map(LABEL, citizen, "select", OPTIONS)).toMatchObject({ kind: "VALUE", value: OPTIONS[0] });
    expect(map(LABEL, citizen, "select", ["US Citizen", "Permanent Resident", "Other"])).toMatchObject({ kind: "VALUE", value: "US Citizen" });
    expect(map(LABEL, base, "select", OPTIONS).kind).toBe("NEEDS_HUMAN");
    expect(map(LABEL, citizen, "select", ["Not a U.S. citizen", "H-1B"]).kind).toBe("NEEDS_HUMAN");
    expect(aiBlockReason({ label: LABEL, kind: "select", options: OPTIONS }, { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true })).toBe("LEGAL_STATUS");
    expect(map(LABEL, citizen, "combobox")).toMatchObject({ kind: "VALUE", choose: "citizenStatus" });
    expect(chooseSavedOption("citizenStatus", OPTIONS, "U.S. Citizen")).toBe(0);
  });
});

describe("follow-ups that name the answer in quotes", () => {
  it("are blank under a real school", () => {
    for (const label of [
      'If you selected "other" above, please write your school below.',
      "If you selected “Other” above, please write your school below.",
      "If you chose 'Other' above, list your school.",
    ]) expect(followUpCondition(label), label).toEqual({ on: "other" });
    expect(followUpCondition('If you answered "Referral" above, who referred you?')).toEqual({ on: "value", value: "referral", negated: false });
    const fields = [{ label: "School", kind: "combobox" }, { label: 'If you selected "other" above, please write your school below.', kind: "text" }];
    const found = followUpAt(fields, 1)!;
    expect(followUpGate(found.condition, fields[found.parent], ["University of North Carolina Wilmington"])).toBe("UNMET");
    expect(followUpGate({ on: "value", value: "referral", negated: false }, fields[0], ["Employee referral"])).toBe("MET");
  });
});

describe("commuting from here", () => {
  const LABEL = "Can you currently commute to our office in Bucktown, Chicago or Seattle, Washington?*";

  it("is the user's when the offices are elsewhere, with its choices offered", () => {
    expect(isCommuteElsewhere(LABEL, "Wilmington")).toBe(true);
    expect(isCommuteElsewhere("Can you currently commute to our office in Wilmington?", "Wilmington")).toBe(false);
    expect(isCommuteElsewhere("Are you able to commute or relocate to Chicago now?", "Wilmington")).toBe(false);
    expect(map(LABEL, { ...base, inOfficeOk: "onsite_ok", willingToRelocate: true }, "combobox")).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    const entry = reportEntry({ label: LABEL, kind: "combobox", required: true, outcome: "NEEDS_YOU", source: "none", options: YN });
    expect(inlineFix(entry)).toEqual({ input: "select", options: YN });
  });
});

describe("three of the past five years", () => {
  const set = { ...base, setup: setupFactsSchema.parse({ livedInUsThreeOfFive: true }) };

  it("is the saved answer, for these numbers only", () => {
    for (const label of [
      "Have you lived in the United States for at least 3 of the past 5 years?",
      "Have you lived in the United States for at least 3 of the past 5 years, excluding vacations outside of the US?",
      "Have you resided in the U.S. for 3 out of the last 5 years?*",
    ]) expect(map(label, set, "radio", YN), label).toMatchObject({ kind: "VALUE", value: "Yes" });
    for (const label of ["Have you lived in the United States for at least 5 of the past 7 years?", "Have you lived in the United States for at least 3 of the past 7 years?", "Have you lived in Canada for at least 3 of the past 5 years?"]) {
      expect(map(label, set, "radio", YN).kind, label).toBe("NEEDS_HUMAN");
    }
    expect(map("Have you lived in the United States for at least 3 of the past 5 years?", base, "radio", YN).kind).toBe("NEEDS_HUMAN");
  });
});
