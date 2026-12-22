import { describe, expect, it } from "vitest";
import { chooseEeoOption, eeoTopic, mapEeoOptions, planEeo, type EeoAnswers } from "./eeo-mapping";
import { mapField } from "./form-field-mapping";

// The real Affirm option lists.
const GENDER_IDENTITY = ["Female", "Male", "Non-binary", "I prefer not to say", "I prefer to self describe"];
const RACE = [
  "Black/African American", "East Asian", "Latinx", "Middle Eastern", "Multiracial/Multiethnic", "Indigenous/Aboriginal (e.g. Native American, First Nations)",
  "Pacific Islander", "South Asian", "Southeast Asian", "White", "I prefer not to say", "I prefer to self describe",
];
const GENDER = ["Male", "Female", "Decline To Self Identify"];
const HISPANIC = ["Yes", "No", "Decline To Self Identify"];
const VETERAN = ["I am not a protected veteran", "I identify as one or more of the classifications of a protected veteran", "I don't wish to answer"];
const DISABILITY = ["Yes, I have a disability (or previously had a disability)", "No, I don't have a disability", "I don't wish to answer"];

const Q_GENDER_ID = "How do you identify? (gender identity)";
const Q_RACE = "How do you identify? (race/ethnicity)";

const base: EeoAnswers = { gender: "DECLINE", raceEthnicity: "DECLINE", hispanicLatino: "DECLINE", veteranStatus: "DECLINE", disabilityStatus: "DECLINE" };
const with_ = (o: Partial<EeoAnswers>): EeoAnswers => ({ ...base, ...o });

describe("eeoTopic", () => {
  it.each([
    [Q_GENDER_ID, "gender"], [Q_RACE, "race"], ["Gender", "gender"], ["Are you Hispanic/Latino?", "hispanic"], ["Veteran Status", "veteran"],
    ["Disability Status", "disability"], ["Do you identify as transgender?", "other"], ["What is your sexual orientation?", "other"],
    ["Gender pronouns", "other"], ["How do you identify?", "other"],
  ])("%s -> %s", (label, topic) => expect(eeoTopic(label)).toBe(topic));
});

describe("mapEeoOptions with the real option lists", () => {
  it("gender identity / gender", () => {
    expect(mapEeoOptions(Q_GENDER_ID, with_({ gender: "Male" }), GENDER_IDENTITY)).toEqual(["Male"]);
    expect(mapEeoOptions(Q_GENDER_ID, with_({ gender: "Female" }), GENDER_IDENTITY)).toEqual(["Female"]);
    expect(mapEeoOptions(Q_GENDER_ID, with_({ gender: "Non-binary" }), GENDER_IDENTITY)).toEqual(["Non-binary"]);
    expect(mapEeoOptions(Q_GENDER_ID, with_({ gender: "DECLINE" }), GENDER_IDENTITY)).toEqual(["I prefer not to say"]);
    expect(mapEeoOptions("Gender", with_({ gender: "Male" }), GENDER)).toEqual(["Male"]);
    expect(mapEeoOptions("Gender", with_({ gender: "Female" }), GENDER)).toEqual(["Female"]);
    expect(mapEeoOptions("Gender", with_({ gender: "DECLINE" }), GENDER)).toEqual(["Decline To Self Identify"]);
    // No Non-binary option here: left for the human, never "self describe" or a different gender.
    expect(mapEeoOptions("Gender", with_({ gender: "Non-binary" }), GENDER)).toBeNull();
  });

  it("race: every value, several values, unmatched -> decline, DECLINE", () => {
    const cases: Array<[string, string]> = [
      ["Black or African American", "Black/African American"], ["White", "White"], ["Hispanic or Latino", "Latinx"],
      ["American Indian or Alaska Native", RACE[5] ?? ""], ["Native Hawaiian or Other Pacific Islander", "Pacific Islander"],
      ["East Asian", "East Asian"], ["South Asian", "South Asian"], ["Southeast Asian", "Southeast Asian"], ["Middle Eastern", "Middle Eastern"],
      ["Two or More Races", "Multiracial/Multiethnic"],
    ];
    for (const [stored, option] of cases) expect(mapEeoOptions(Q_RACE, with_({ raceEthnicity: [stored] }), RACE)).toEqual([option]);
    expect(mapEeoOptions(Q_RACE, with_({ raceEthnicity: ["White", "South Asian"] }), RACE)).toEqual(["White", "South Asian"]);
    // "Asian" alone cannot be told apart (East/South/Southeast): nothing matches, so decline.
    expect(mapEeoOptions(Q_RACE, with_({ raceEthnicity: ["Asian"] }), RACE)).toEqual(["I prefer not to say"]);
    expect(mapEeoOptions(Q_RACE, with_({ raceEthnicity: [] }), RACE)).toEqual(["I prefer not to say"]);
    expect(mapEeoOptions(Q_RACE, with_({ raceEthnicity: "DECLINE" }), RACE)).toEqual(["I prefer not to say"]);
    expect(mapEeoOptions(Q_RACE, with_({ raceEthnicity: ["Martian", "White"] }), RACE)).toEqual(["White"]);
  });

  it("hispanic / latino", () => {
    expect(mapEeoOptions("Are you Hispanic/Latino?", with_({ hispanicLatino: true }), HISPANIC)).toEqual(["Yes"]);
    expect(mapEeoOptions("Are you Hispanic/Latino?", with_({ hispanicLatino: false }), HISPANIC)).toEqual(["No"]);
    expect(mapEeoOptions("Are you Hispanic/Latino?", with_({ hispanicLatino: "DECLINE" }), HISPANIC)).toEqual(["Decline To Self Identify"]);
  });

  it("veteran status", () => {
    const q = "Veteran Status";
    for (const stored of ["I am not a protected veteran", "Not a veteran", "No"]) expect(mapEeoOptions(q, with_({ veteranStatus: stored }), VETERAN)).toEqual([VETERAN[0]]);
    for (const stored of ["I am a protected veteran", "Yes"]) expect(mapEeoOptions(q, with_({ veteranStatus: stored }), VETERAN)).toEqual([VETERAN[1]]);
    expect(mapEeoOptions(q, with_({ veteranStatus: "DECLINE" }), VETERAN)).toEqual(["I don't wish to answer"]);
  });

  it("disability status", () => {
    const q = "Disability Status";
    for (const stored of ["No", "No, I do not have a disability", "No, I don't have a disability"]) expect(mapEeoOptions(q, with_({ disabilityStatus: stored }), DISABILITY)).toEqual([DISABILITY[1]]);
    for (const stored of ["Yes", "Yes, I have a disability"]) expect(mapEeoOptions(q, with_({ disabilityStatus: stored }), DISABILITY)).toEqual([DISABILITY[0]]);
    expect(mapEeoOptions(q, with_({ disabilityStatus: "DECLINE" }), DISABILITY)).toEqual(["I don't wish to answer"]);
  });

  it("never picks 'self describe' and leaves uncovered questions blank", () => {
    expect(chooseEeoOption(["I prefer to self describe"], { candidates: ["I prefer to self describe"], decline: false })).toBeNull();
    expect(chooseEeoOption(["I prefer to self describe"], { candidates: [], decline: true })).toBeNull();
    for (const q of ["Do you identify as transgender?", "What is your sexual orientation?"]) {
      expect(planEeo(q, with_({ gender: "Male" }))).toEqual({ kind: "LEAVE" });
      expect(mapEeoOptions(q, with_({ gender: "Male" }), ["Yes", "No", "I prefer not to say"])).toBeNull();
    }
  });

  it("a protected-veteran answer can never land on the 'not' option", () => {
    expect(chooseEeoOption(["I am not a protected veteran"], { candidates: ["I am a protected veteran"], decline: false })).toBeNull();
  });
});

describe("mapField routes EEO fields to the EEO mapper", () => {
  const answers = { fullName: "A B", email: "a@b.test" };
  const eeo = with_({ gender: "Female", veteranStatus: "No" });
  const f = (label: string, kind: "select" | "combobox" | "text", options?: string[]) => ({ key: "k", label, kind, required: true, ...(options ? { options } : {}) });

  it("without consented answers: blank", () => {
    expect(mapField(f("Gender", "select", GENDER), answers)).toEqual({ kind: "NEEDS_HUMAN", reason: "EEO" });
    expect(mapField(f("Gender", "select", GENDER), answers, null)).toEqual({ kind: "NEEDS_HUMAN", reason: "EEO" });
  });
  it("with them: native options resolved, comboboxes get picks, text and uncovered questions stay blank", () => {
    expect(mapField(f("Gender", "select", GENDER), answers, eeo)).toEqual({ kind: "VALUE", value: "Female" });
    expect(mapField(f("Veteran Status", "select", VETERAN), answers, eeo)).toEqual({ kind: "VALUE", value: "I am not a protected veteran" });
    expect(mapField(f(Q_RACE, "combobox"), answers, eeo)).toMatchObject({ kind: "EEO_PICKS" });
    expect(mapField(f("If you self describe, please specify (gender)", "text"), answers, eeo)).toEqual({ kind: "NEEDS_HUMAN", reason: "EEO" });
    expect(mapField(f("Do you identify as transgender?", "combobox"), answers, eeo)).toEqual({ kind: "NEEDS_HUMAN", reason: "EEO" });
  });
});
